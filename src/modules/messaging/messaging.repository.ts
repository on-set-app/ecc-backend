import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type ApplicationStatus,
  type MessageKind,
  type Thread,
} from "@prisma/client";

import { ConversationStatuses, type ConversationStatus } from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";

import type {
  DerivedConversation,
  LatestBookingState,
} from "./messaging.conversation";
import type {
  MessageWithFromUser,
  ThreadWithApplicationStatus,
  ThreadWithEmbeds,
} from "./messaging.mapper";
import { closeOpenThreadsBetween } from "./thread-closure";

export interface ListThreadsForUserFilter {
  readonly side: "TALENT" | "PRODUCER";
  readonly profileId: string;
  readonly state?: "open" | "all";
  // ON-SET Phase 2: optional conversation-status filter (inbox
  // segments). Rides the composite
  // (talentId|producerId, conversationStatus, lastMessageAt) indexes so
  // the filtered inbox stays a single index scan.
  readonly status?: ConversationStatus;
  readonly cursorId?: string;
  readonly limit: number;
}

export interface ListMessagesFilter {
  readonly threadId: string;
  readonly cursorId?: string;
  readonly limit: number;
}

export interface CreateUserMessageData {
  readonly threadId: string;
  readonly fromId: string;
  readonly toId: string;
  readonly body: string;
  readonly flagged: boolean;
}

export interface CreateSystemMessageData {
  readonly threadId: string;
  // SYSTEM messages are always "addressed" to the OTHER side of the
  // thread (the side whose unread count should bump). Caller resolves.
  readonly toId: string;
  readonly body: string;
  readonly systemEventType: string;
  // Booking-narration SYSTEM messages reference the booking they
  // narrate — mobile uses this to render the interactive offer card.
  // Undefined/absent for non-booking system messages (e.g. thread
  // welcome message on shortlist).
  readonly bookingId?: string;
  // QA 2026-11-02: the template tokens, so the line can be re-rendered for
  // each viewer at read time.
  readonly systemParams?: Readonly<Record<string, string | undefined>>;
}

/** Status + open/closed of a thread before and after a sync. */
export interface ConversationSync {
  readonly threadId: string;
  readonly before: { status: ConversationStatus; open: boolean };
  readonly after: { status: ConversationStatus; open: boolean };
}

/** A thread id plus the viewer's last-read stamp, for unread counting. */
export interface ThreadReadMark {
  readonly id: string;
  readonly readAt: Date | null;
}

@Injectable()
export class MessagingRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  /**
   * Minimal participant lookup — used by cache invalidation after a
   * SYSTEM message append, where the caller only holds the threadId.
   */
  findParticipants(
    threadId: string,
  ): Promise<{ talentId: string; producerId: string } | null> {
    return this.prisma.thread.findUnique({
      where: { id: threadId },
      select: { talentId: true, producerId: true },
    });
  }

  /**
   * Round 4 C1: the user ids behind a thread's two profiles, to drop their
   * app-icon badges when the thread opens or closes. Two primary-key reads,
   * used only on those (rare) transitions.
   */
  async findParticipantUserIds(
    talentId: string,
    producerId: string,
  ): Promise<{ talentUserId: string | null; producerUserId: string | null }> {
    const [talent, producer] = await Promise.all([
      this.prisma.talentProfile.findUnique({
        where: { id: talentId },
        select: { userId: true },
      }),
      this.prisma.producerProfile.findUnique({
        where: { id: producerId },
        select: { userId: true },
      }),
    ]);
    return {
      talentUserId: talent?.userId ?? null,
      producerUserId: producer?.userId ?? null,
    };
  }

  /**
   * Look up a thread with every embed needed for the wire view: the
   * application + role + project context, both participant profiles,
   * and the most-recent message for the inbox preview. Unread counts come
   * separately from countUnreadByThread.
   */
  findById(id: string): Promise<ThreadWithApplicationStatus | null> {
    return this.prisma.thread.findUnique({
      where: { id },
      include: this.threadDetailInclude(),
    }) as Promise<ThreadWithApplicationStatus | null>;
  }

  /**
   * Close every open thread between one talent and one producer (block).
   * Returns how many it closed. The block's own transaction runs the same
   * write (thread-closure.ts); this is the listener's safety net.
   */
  closeOpenBetween(talentId: string, producerId: string): Promise<number> {
    return closeOpenThreadsBetween(this.prisma, talentId, producerId);
  }

  /**
   * QA 2026-11-02 (N-3): closed threads between the pair that an unblock may
   * reopen. A thread whose talent or producer account is deleted or
   * suspended was closed for that reason, not the block, and stays shut.
   */
  findClosedBetween(
    talentId: string,
    producerId: string,
  ): Promise<Array<{ applicationId: string }>> {
    const liveUser = { deletedAt: null, suspendedAt: null };
    return this.prisma.thread.findMany({
      where: {
        talentId,
        producerId,
        closedAt: { not: null },
        talent: { deletedAt: null, user: liveUser },
        producer: { deletedAt: null, user: liveUser },
      },
      select: { applicationId: true },
    });
  }

  /** Resolve a thread by application id (the natural unique key). */
  // Application status rides along so the service can distinguish
  // booking-lifecycle closes (reopenable while SHORTLISTED) from
  // application-terminal closes (never reopened).
  findByApplicationId(
    applicationId: string,
  ): Promise<(Thread & { application: { status: ApplicationStatus } }) | null> {
    return this.prisma.thread.findUnique({
      where: { applicationId },
      include: { application: { select: { status: true } } },
    });
  }

  /**
   * Inbox query. Talents read by their talentId, producers by their
   * producerId. Closed threads are filtered out unless state='all'.
   * Ordered by lastMessageAt desc so the freshest conversation sits
   * at the top — matches the inbox UX.
   */
  listForUser(filter: ListThreadsForUserFilter): Promise<ThreadWithEmbeds[]> {
    const where: Prisma.ThreadWhereInput =
      filter.side === "TALENT"
        ? { talentId: filter.profileId }
        : { producerId: filter.profileId };
    // ARCHIVED threads are, by invariant, always closed — applying the
    // default open-only filter alongside status=ARCHIVED would return an
    // always-empty page. The explicit status filter subsumes the
    // open/closed distinction, so the closedAt narrowing only applies to
    // the non-archived statuses.
    if (
      filter.state !== "all" &&
      filter.status !== ConversationStatuses.Archived
    ) {
      where.closedAt = null;
    }
    if (filter.status) {
      where.conversationStatus = filter.status;
    }

    return this.prisma.thread.findMany({
      where,
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      orderBy: [{ lastMessageAt: "desc" }, { id: "desc" }],
      include: this.threadInclude(),
    }) as Promise<ThreadWithEmbeds[]>;
  }

  /**
   * Total unread across all of a user's open threads. Used by the
   * messages-tab badge fast-path.
   *
   * Implementation: pull each open thread's lastMessageAt + the user's
   * lastReadAt + a per-thread message count newer than readAt, sum up.
   * For Sprint 6 this is a single Prisma query with a `_count` filter
   * — fine at the expected thread-per-user scale (<100). If it grows,
   * promote to a materialized counter on the User row.
   */
  async countUnreadForUser(
    side: "TALENT" | "PRODUCER",
    profileId: string,
  ): Promise<number> {
    const where: Prisma.ThreadWhereInput =
      side === "TALENT"
        ? { talentId: profileId, closedAt: null }
        : { producerId: profileId, closedAt: null };
    const threads = await this.prisma.thread.findMany({
      where,
      select: { id: true, talentLastReadAt: true, producerLastReadAt: true },
    });
    const counts = await this.countUnreadByThread(
      side,
      threads.map((t) => ({
        id: t.id,
        readAt: side === "TALENT" ? t.talentLastReadAt : t.producerLastReadAt,
      })),
    );
    let total = 0;
    for (const count of counts.values()) total += count;
    return total;
  }

  /**
   * Unread messages per thread for one side, in ONE query. A message is
   * unread for the viewer when it is newer than their read mark AND it is
   * either a USER message from the other side or a SYSTEM line addressed to
   * them (toId). A SYSTEM line narrating the viewer's OWN action is
   * addressed to the other side, so it never counts for the actor.
   *
   * The read mark is per-row, which Prisma's `_count` cannot correlate; the
   * marks are passed in and matched with a VALUES list instead.
   */
  async countUnreadByThread(
    side: "TALENT" | "PRODUCER",
    marks: readonly ThreadReadMark[],
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (marks.length === 0) return counts;
    const values = Prisma.join(
      marks.map(
        (m) =>
          // createdAt is a UTC `timestamp` (no zone): pin the comparison to
          // UTC so the session's TimeZone setting cannot shift the mark.
          Prisma.sql`(${m.id}, (${(m.readAt ?? new Date(0)).toISOString()}::timestamptz AT TIME ZONE 'UTC'))`,
      ),
    );
    const rows = await this.prisma.$queryRaw<
      Array<{ threadId: string; count: number }>
    >(Prisma.sql`
      SELECT m."threadId" AS "threadId", COUNT(*)::int AS "count"
      FROM "Message" m
      JOIN (VALUES ${values}) AS r("threadId", "readAt")
        ON r."threadId" = m."threadId"
      LEFT JOIN "User" f ON f."id" = m."fromId"
      LEFT JOIN "User" t ON t."id" = m."toId"
      WHERE m."createdAt" > r."readAt"
        AND (
          (m."kind" = 'USER' AND f."role"::text IS DISTINCT FROM ${side})
          OR (m."kind" = 'SYSTEM' AND t."role"::text = ${side})
        )
      GROUP BY m."threadId"
    `);
    for (const row of rows) counts.set(row.threadId, Number(row.count));
    return counts;
  }

  /** The viewer's language, for read-time rendering of SYSTEM lines. */
  async findUserLocale(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { locale: true },
    });
    return user?.locale ?? null;
  }

  /**
   * Paginate messages within a thread, newest first. Cursor-pagination
   * matches the chat UX: load the most recent N, then on scroll-up
   * load older messages by passing the oldest visible id as cursor.
   */
  listMessages(filter: ListMessagesFilter): Promise<MessageWithFromUser[]> {
    return this.prisma.message.findMany({
      where: { threadId: filter.threadId },
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: this.messageFromInclude,
    });
  }

  // ---------------------------------------------------------------------------
  // Writes
  // ---------------------------------------------------------------------------

  /**
   * Idempotent thread creation — the listener calls this on every
   * `application.shortlisted`, including re-shortlist after a declined
   * booking. The `applicationId` unique constraint guarantees one
   * thread per application; we read first and return existing if found
   * to avoid the unique-violation path.
   */
  async upsertThread(data: {
    applicationId: string;
    talentId: string;
    producerId: string;
  }): Promise<Thread> {
    return this.prisma.thread.upsert({
      where: { applicationId: data.applicationId },
      update: {},
      create: {
        applicationId: data.applicationId,
        talentId: data.talentId,
        producerId: data.producerId,
      },
    });
  }

  /**
   * Append a USER message + bump the thread's `lastMessageAt` in one
   * transaction. The bump makes inbox ordering correct on the next
   * read without a denormalization rebuild. The recipient's
   * `lastReadAt` stays untouched so unread count rises.
   */
  async appendUserMessageInTransaction(
    data: CreateUserMessageData,
  ): Promise<MessageWithFromUser> {
    return this.prisma.$transaction(async (tx) => {
      const message = await tx.message.create({
        data: {
          thread: { connect: { id: data.threadId } },
          from: { connect: { id: data.fromId } },
          to: { connect: { id: data.toId } },
          kind: "USER",
          body: data.body,
          flagged: data.flagged,
        },
        include: this.messageFromInclude,
      });
      await tx.thread.update({
        where: { id: data.threadId },
        data: { lastMessageAt: message.createdAt },
      });
      return message;
    });
  }

  /**
   * Append a SYSTEM message. Caller is the listener — fromId is null
   * (system has no user identity), toId is the recipient (the side
   * whose badge should pulse). systemEventType is the upstream
   * domain event for mobile rendering hints.
   */
  async appendSystemMessageInTransaction(
    data: CreateSystemMessageData,
  ): Promise<MessageWithFromUser> {
    return this.prisma.$transaction(async (tx) => {
      const message = await tx.message.create({
        data: {
          thread: { connect: { id: data.threadId } },
          to: { connect: { id: data.toId } },
          kind: "SYSTEM",
          body: data.body,
          systemEventType: data.systemEventType,
          ...(data.systemParams
            ? { systemParams: stripUndefined(data.systemParams) }
            : {}),
          booking: data.bookingId
            ? { connect: { id: data.bookingId } }
            : undefined,
        },
        include: this.messageFromInclude,
      });
      await tx.thread.update({
        where: { id: data.threadId },
        data: { lastMessageAt: message.createdAt },
      });
      return message;
    });
  }

  /** Mark caller's side as read up to NOW. */
  markRead(threadId: string, side: "TALENT" | "PRODUCER"): Promise<Thread> {
    return this.prisma.thread.update({
      where: { id: threadId },
      data:
        side === "TALENT"
          ? { talentLastReadAt: new Date() }
          : { producerLastReadAt: new Date() },
    });
  }

  /**
   * Update the denormalized conversation status; optionally stamp
   * closedAt in the same write. Single write path for every
   * listener-driven transition — callers (MessagingService) own the
   * guard logic (never reopen, ARCHIVED-idempotence); this method just
   * persists.
   */
  setConversationStatus(
    threadId: string,
    status: ConversationStatus,
    opts?: { close?: boolean },
  ): Promise<Thread> {
    return this.prisma.thread.update({
      where: { id: threadId },
      data: {
        conversationStatus: status,
        ...(opts?.close ? { closedAt: new Date() } : {}),
      },
    });
  }

  /**
   * Soft-close a thread (no more USER messages allowed). A closed
   * thread is by definition ARCHIVED — the two stamps always travel
   * together, so this delegates to the single status write path.
   */
  closeThread(threadId: string): Promise<Thread> {
    return this.setConversationStatus(threadId, ConversationStatuses.Archived, {
      close: true,
    });
  }

  /**
   * QA 2026-11-02: re-derive the thread's status from the committed booking
   * state under a row lock. Concurrent listeners for the same application
   * serialize on the lock, and each one reads the bookings AFTER acquiring
   * it, so the last writer always writes the answer for the latest state.
   * `derive` is the policy (see messaging.conversation.ts); this persists.
   */
  async syncConversation(
    applicationId: string,
    derive: (
      applicationStatus: ApplicationStatus,
      latest: LatestBookingState | null,
    ) => DerivedConversation | null,
  ): Promise<ConversationSync | null> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>(
        Prisma.sql`SELECT "id" FROM "Thread" WHERE "applicationId" = ${applicationId} FOR UPDATE`,
      );
      const id = locked[0]?.id;
      if (!id) return null;
      const thread = await tx.thread.findUniqueOrThrow({
        where: { id },
        include: {
          application: { select: { status: true } },
          talent: {
            select: {
              blockedProducers: true,
              user: { select: { deletedAt: true } },
            },
          },
          producer: { select: { user: { select: { deletedAt: true } } } },
        },
      });
      const before = {
        status: thread.conversationStatus,
        open: thread.closedAt === null,
      };
      // A deleted account's threads were archived by the deletion itself.
      // The booking.cancelled events that deletion emits must not re-derive
      // them back open (once listeners ran inside the request, they did).
      if (thread.talent.user.deletedAt || thread.producer.user.deletedAt) {
        return { threadId: id, before, after: before };
      }
      const latest = await tx.booking.findFirst({
        where: { applicationId },
        orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
        select: { status: true, acceptedAt: true },
      });
      const next = derive(thread.application.status, latest);
      if (!next) return { threadId: id, before, after: before };
      // A block keeps the thread shut whatever the bookings say.
      const blocked = thread.talent.blockedProducers.includes(
        thread.producerId,
      );
      const after = { status: next.status, open: next.open && !blocked };
      if (after.status !== before.status || after.open !== before.open) {
        await tx.thread.update({
          where: { id },
          data: {
            conversationStatus: after.status,
            // First close wins: never re-stamp an existing closedAt.
            closedAt: after.open ? null : (thread.closedAt ?? new Date()),
          },
        });
      }
      return { threadId: id, before, after };
    });
  }

  /**
   * Reopen a booking-archived thread for a fresh offer: back to PENDING
   * with closedAt cleared. Guarded by the service (application must
   * still be SHORTLISTED) — this method just persists.
   */
  reopenThread(threadId: string): Promise<Thread> {
    return this.prisma.thread.update({
      where: { id: threadId },
      data: {
        conversationStatus: ConversationStatuses.Pending,
        closedAt: null,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Shared include shapes — single source of truth so the mapper's
  // ThreadWithEmbeds / MessageWithFromUser types always match the
  // hydrated rows.
  // ---------------------------------------------------------------------------

  // Participant + preview + unread parts shared by both the inbox list and
  // the single-thread read. Kept separate from the `application` select so
  // the two callers can differ ONLY in whether they hydrate the
  // application's lifecycle status — see threadInclude / threadDetailInclude.
  private threadIncludeBase() {
    return {
      talent: {
        include: {
          user: { select: { id: true } },
          // Inbox rows only render the primary headshot avatar — narrow
          // to that single row instead of hydrating the whole gallery.
          mediaAssets: {
            where: {
              deletedAt: null,
              isPrimary: true,
              kind: "IMAGE" as const,
            },
            take: 1,
            select: {
              url: true,
              thumbUrl: true,
              isPrimary: true,
              kind: true,
              deletedAt: true,
            },
          },
        },
      },
      producer: { include: { user: { select: { id: true } } } },
      // Most-recent message — drives the inbox row preview
      messages: {
        orderBy: { createdAt: "desc" as const },
        take: 1,
        select: {
          id: true,
          body: true,
          kind: true,
          createdAt: true,
          systemEventType: true,
          systemParams: true,
        },
      },
      // Unread counts are NOT embedded: they depend on the viewer's per-row
      // read mark, which a `_count` filter cannot see. The service fills
      // them in from countUnreadByThread (one query per page).
    } as const;
  }

  // Inbox list include — application status is intentionally NOT hydrated
  // here: the list projection never surfaces it, and keeping this query
  // byte-for-byte minimal preserves the inbox hot path.
  //
  // The full `project: true` include below deliberately carries
  // shootStart/shootEnd/city — ThreadContextPreview surfaces them for
  // the thread-screen context strip, at zero extra query cost.
  private threadInclude() {
    return {
      application: {
        select: {
          id: true,
          role: { include: { project: true } },
        },
      },
      ...this.threadIncludeBase(),
    } as const;
  }

  // Single-thread read include — adds the application's lifecycle status,
  // which ThreadDetailView surfaces so the thread screen can gate the
  // "Send booking offer" affordance without a second round-trip.
  private threadDetailInclude() {
    return {
      application: {
        select: {
          id: true,
          status: true,
          role: { include: { project: true } },
        },
      },
      ...this.threadIncludeBase(),
    } as const;
  }

  private readonly messageFromInclude = {
    from: {
      include: {
        talentProfile: { select: { displayName: true } },
        producerProfile: { select: { companyName: true } },
      },
    },
  } as const;

  /** Used by tests + service to assert `kind` is one of MessageKind. */
  static readonly KIND_USER: MessageKind = "USER";
  static readonly KIND_SYSTEM: MessageKind = "SYSTEM";
}

// JSON columns cannot hold `undefined`; drop absent tokens.
function stripUndefined(
  params: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}
