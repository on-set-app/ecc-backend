import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type ApplicationStatus,
  type MessageKind,
  type Thread,
} from "@prisma/client";

import {
  ConversationStatuses,
  NotificationSubjectTypes,
  NotificationTypes,
  type ConversationStatus,
} from "@shared";

import { escapeLikePattern } from "../../infra/prisma/like-pattern";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { CONTACT_REDACTION_MARKER } from "../moderation/moderation.constants";

import type {
  DerivedConversation,
  LatestBookingState,
} from "./messaging.conversation";
import type {
  MessageWithFromUser,
  ThreadWithApplicationStatus,
  ThreadWithEmbeds,
} from "./messaging.mapper";
import { foldArabic, foldArabicSql } from "./arabic-fold";
import { closeOpenThreadsBetween } from "./thread-closure";
import type { ThreadListPosition } from "./thread-list-cursor";

type Side = "TALENT" | "PRODUCER";

export interface ListThreadsForUserFilter {
  readonly side: Side;
  readonly profileId: string;
  readonly state?: "open" | "all";
  // ON-SET Phase 2: optional conversation-status filter (inbox
  // segments).
  readonly status?: ConversationStatus;
  // UX phase B2 inbox modes and search (see listForUser).
  readonly unread?: boolean;
  readonly pinned?: boolean;
  readonly q?: string;
  /** Resume strictly after this position; absent on the first page. */
  readonly after?: ThreadListPosition;
  readonly limit: number;
}

/** UX phase B2: a listed thread and its position in the inbox order. */
export interface ListedThread {
  readonly thread: ThreadWithEmbeds;
  readonly position: ThreadListPosition;
}

export interface ListMessagesFilter {
  readonly threadId: string;
  readonly cursorId?: string;
  readonly limit: number;
  /** Update 5: only messages edited or deleted after this time. */
  readonly changedSince?: Date;
}

/** Update 5: what an edit or delete checks about its target message. */
export interface MessageChangeTarget {
  readonly id: string;
  readonly kind: MessageKind;
  readonly fromId: string | null;
  readonly body: string;
  readonly createdAt: Date;
  readonly deletedAt: Date | null;
}

/** Update 5: a sender's edit, applied only while every condition holds. */
export interface EditOwnMessageData {
  readonly threadId: string;
  readonly messageId: string;
  readonly fromId: string;
  readonly body: string;
  readonly flagged: boolean;
  readonly now: Date;
  /** Only a message sent after this time is still editable. */
  readonly sentAfter: Date;
}

export interface CreateUserMessageData {
  readonly threadId: string;
  readonly fromId: string;
  readonly toId: string;
  readonly body: string;
  readonly flagged: boolean;
  /** UX phase B2: a USER message of the same thread (checked by the service). */
  readonly replyToId?: string;
  /** The sender app's id for this message; unique per sender. */
  readonly clientMessageId?: string | null;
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
   * Inbox query: one page (limit + 1 rows) of the viewer's own threads.
   * Talents read by their talentId, producers by their producerId; closed
   * threads are filtered out unless state='all'; a talent never sees the
   * thread of their rejected application (`visibleToSide`). That scoping
   * is the whole visibility rule, and every UX phase B2 filter narrows
   * inside it, so `q` can never reach another person's thread.
   *
   * Order (UX phase B2): the viewer's pinned threads first, newest pin
   * first, then the rest by lastMessageAt desc; ties by lastMessageAt
   * desc, then id desc. The page is keyset-paged on that position.
   *
   * The page of ids is one raw statement (the unread filter compares each
   * thread's own read mark, which Prisma's `where` cannot express); the
   * rows are then hydrated with the usual include and put back in order.
   * The position comes from the page statement, so a write landing
   * between the two reads cannot move the next cursor.
   *
   * Indexes: (talentId|producerId, lastMessageAt) and the status
   * composites scope the scan to the viewer's threads; (…, *PinnedAt)
   * serves pinned=true; Message(threadId, createdAt) serves unread;
   * Message_body_fold_trgm_idx (trigram GIN on the Arabic-folded body of
   * USER messages) can serve the message-text part of q.
   * The pinned-first order is a top-N sort over the viewer's own threads.
   */
  async listForUser(filter: ListThreadsForUserFilter): Promise<ListedThread[]> {
    const cols = SIDE_COLUMNS[filter.side];
    const conditions = threadListConditions(filter);
    if (filter.after) conditions.push(afterPosition(cols, filter.after));

    const page = await this.prisma.$queryRaw<
      Array<{ id: string; pinnedAt: Date | null; lastMessageAt: Date }>
    >(Prisma.sql`
      SELECT th."id", th.${cols.pinnedAt} AS "pinnedAt", th."lastMessageAt"
      FROM "Thread" th
      WHERE ${Prisma.join(conditions, " AND ")}
      ORDER BY th.${cols.pinnedAt} DESC NULLS LAST,
               th."lastMessageAt" DESC,
               th."id" DESC
      LIMIT ${filter.limit + 1}
    `);
    if (page.length === 0) return [];
    const rows = (await this.prisma.thread.findMany({
      where: { id: { in: page.map((p) => p.id) } },
      include: this.threadInclude(),
    })) as ThreadWithEmbeds[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    // A thread deleted between the two reads is simply left out.
    return page.flatMap((position) => {
      const thread = byId.get(position.id);
      return thread ? [{ thread, position }] : [];
    });
  }

  /**
   * UX phase B2: where one of the viewer's threads sits in the inbox order
   * now — resumes a cursor minted before B2 (`{id}` alone). Null when the
   * thread is not the viewer's.
   */
  async findListPosition(
    side: Side,
    profileId: string,
    threadId: string,
  ): Promise<ThreadListPosition | null> {
    const row = await this.prisma.thread.findFirst({
      where:
        side === "TALENT"
          ? { id: threadId, talentId: profileId }
          : { id: threadId, producerId: profileId },
      select: {
        id: true,
        lastMessageAt: true,
        talentPinnedAt: true,
        producerPinnedAt: true,
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      lastMessageAt: row.lastMessageAt,
      pinnedAt: side === "TALENT" ? row.talentPinnedAt : row.producerPinnedAt,
    };
  }

  /**
   * Update 5: how many threads the inbox's `unread=true` list holds — the
   * default (open) state, no search — counted in one statement with the
   * same conditions listForUser builds, so the Messages tab number and the
   * list can never disagree. Message(threadId, createdAt) serves the EXISTS
   * per thread, as for the list.
   */
  async countUnreadThreads(side: Side, profileId: string): Promise<number> {
    const conditions = threadListConditions({
      side,
      profileId,
      unread: true,
    });
    const rows = await this.prisma.$queryRaw<Array<{ count: number }>>(
      Prisma.sql`
        SELECT COUNT(*)::int AS "count"
        FROM "Thread" th
        WHERE ${Prisma.join(conditions, " AND ")}
      `,
    );
    return Number(rows[0]?.count ?? 0);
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
    // UX phase B2: a talent's rejected-application thread never counts
    // (Q1.7: it is 404 to them); it is normally closed already, but the
    // close is written by a listener after the rejection.
    const where: Prisma.ThreadWhereInput =
      side === "TALENT"
        ? {
            talentId: profileId,
            closedAt: null,
            application: { status: { not: HIDDEN_FROM_TALENT } },
          }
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
   * addressed to the other side, so it never counts for the actor. The rule
   * is `unreadMessage` below, which the inbox's unread filter and
   * mark-all-read share (UX phase B2), so they always agree with this count.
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
      WHERE ${unreadMessage(side, Prisma.sql`r."readAt"`)}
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
   * UX phase B2: a message of THIS thread, for a reply's target check. A
   * message of another thread reads as absent, like an unknown id.
   */
  findMessageInThread(
    threadId: string,
    messageId: string,
  ): Promise<{ id: string; kind: MessageKind } | null> {
    return this.prisma.message.findFirst({
      where: { id: messageId, threadId },
      select: { id: true, kind: true },
    });
  }

  /**
   * Paginate messages within a thread, newest first. Cursor-pagination
   * matches the chat UX: load the most recent N, then on scroll-up
   * load older messages by passing the oldest visible id as cursor.
   */
  listMessages(filter: ListMessagesFilter): Promise<MessageWithFromUser[]> {
    return this.prisma.message.findMany({
      where: {
        threadId: filter.threadId,
        // Update 5: an open chat refreshing the bubbles that changed. A
        // thread's rows are few and found by (threadId, createdAt), so the
        // two stamps need no index of their own.
        ...(filter.changedSince && {
          OR: [
            { editedAt: { gt: filter.changedSince } },
            { deletedAt: { gt: filter.changedSince } },
          ],
        }),
      },
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: this.messageFromInclude,
    });
  }

  /**
   * Update 5: a message of THIS thread, as much as an edit or delete checks.
   * Another thread's message reads as absent, like an unknown id.
   */
  findMessageForChange(
    threadId: string,
    messageId: string,
  ): Promise<MessageChangeTarget | null> {
    return this.prisma.message.findFirst({
      where: { id: messageId, threadId },
      select: {
        id: true,
        kind: true,
        fromId: true,
        body: true,
        createdAt: true,
        deletedAt: true,
      },
    });
  }

  /** Update 5: one message with what its wire view needs. */
  findMessageView(messageId: string): Promise<MessageWithFromUser | null> {
    return this.prisma.message.findUnique({
      where: { id: messageId },
      include: this.messageFromInclude,
    });
  }

  /** A sender's message by the app's own id for it (a retried send). */
  findByClientMessageId(
    fromId: string,
    clientMessageId: string,
  ): Promise<MessageWithFromUser | null> {
    return this.prisma.message.findUnique({
      where: { fromId_clientMessageId: { fromId, clientMessageId } },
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
          ...(data.replyToId
            ? { replyTo: { connect: { id: data.replyToId } } }
            : {}),
          ...(data.clientMessageId
            ? { clientMessageId: data.clientMessageId }
            : {}),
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

  /**
   * Update 5: the sender's edit, in one transaction. The conditions are
   * checked on the locked row itself (a USER message of this thread, by
   * this sender, not deleted, not moderated, sent after `sentAfter`), so a
   * racing delete, a second edit or the window closing in between cannot
   * slip through; the text it replaces goes to MessageEdit (reports only).
   * Returns the updated message, or null when a condition no longer held
   * (the caller works out which).
   */
  async editOwnMessage(
    data: EditOwnMessageData,
  ): Promise<MessageWithFromUser | null> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ previousBody: string }>>(
        Prisma.sql`
          WITH prev AS (
            SELECT "id", "body"
            FROM "Message"
            WHERE "id" = ${data.messageId}
              AND "threadId" = ${data.threadId}
              AND "fromId" = ${data.fromId}
              AND "kind" = 'USER'
              AND "deletedAt" IS NULL
              AND "body" <> ${CONTACT_REDACTION_MARKER}
              AND "createdAt" > ${utcParam(data.sentAfter)}
            FOR UPDATE
          )
          UPDATE "Message" m
          SET "body" = ${data.body},
              "flagged" = ${data.flagged},
              "editedAt" = ${utcParam(data.now)}
          FROM prev
          WHERE m."id" = prev."id"
          RETURNING prev."body" AS "previousBody"
        `,
      );
      const previous = rows[0];
      if (!previous) return null;
      await tx.messageEdit.create({
        data: {
          messageId: data.messageId,
          body: previous.previousBody,
          replacedAt: data.now,
        },
      });
      return tx.message.findUniqueOrThrow({
        where: { id: data.messageId },
        include: this.messageFromInclude,
      });
    });
  }

  /**
   * Update 5: the sender deletes their message, in one conditional write:
   * the text moves to `deletedBody` (read by an admin's report view only)
   * and `body` is left "", so nothing that reads `body` (the chat, the
   * inbox preview, reply quotes, search) can return it. Answers whether
   * this call deleted it (false: not theirs, or already deleted).
   */
  async deleteOwnMessage(args: {
    readonly threadId: string;
    readonly messageId: string;
    readonly fromId: string;
    readonly now: Date;
  }): Promise<boolean> {
    const count = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "Message"
      SET "deletedBody" = "body",
          "body" = '',
          "deletedAt" = ${utcParam(args.now)}
      WHERE "id" = ${args.messageId}
        AND "threadId" = ${args.threadId}
        AND "fromId" = ${args.fromId}
        AND "kind" = 'USER'
        AND "deletedAt" IS NULL
    `);
    return count > 0;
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
   * The reader's own unread chat bell rows (MESSAGE_RECEIVED), for one
   * thread or, with `threadId` null, for every thread, marked read with
   * the chat. Only `userId`'s rows; answers how many changed. Served by the
   * (userId, readAt) index: it reads only the user's unread rows.
   */
  async markChatNotificationsRead(
    userId: string,
    threadId: string | null,
    now = new Date(),
  ): Promise<number> {
    const { count } = await this.prisma.notification.updateMany({
      where: {
        userId,
        readAt: null,
        type: NotificationTypes.MessageReceived,
        subjectType: NotificationSubjectTypes.Thread,
        ...(threadId !== null && { subjectId: threadId }),
      },
      data: { readAt: now },
    });
    return count;
  }

  /**
   * UX phase B2: mark every thread the viewer can list (open and closed)
   * read on their side, in ONE statement. Only threads with something
   * unread are written (same rule as countUnreadByThread), and their count
   * is the answer. The other side's read mark is never touched, and a
   * mark is never moved back (a later single mark-read may have landed
   * first). A concurrent call waits on the row locks and then finds
   * nothing unread.
   */
  markAllRead(
    side: Side,
    profileId: string,
    now = new Date(),
  ): Promise<number> {
    const cols = SIDE_COLUMNS[side];
    const at = utcParam(now);
    return this.prisma.$executeRaw(Prisma.sql`
      UPDATE "Thread" th
      SET ${cols.readAt} = GREATEST(
            COALESCE(th.${cols.readAt}, '-infinity'::timestamp),
            ${at}
          ),
          "updatedAt" = ${at}
      WHERE ${Prisma.join(
        [
          Prisma.sql`th.${cols.owner} = ${profileId}`,
          ...visibleToSide(side),
          hasUnreadMessage(side, Prisma.sql`th.${cols.readAt}`),
        ],
        " AND ",
      )}
    `);
  }

  /**
   * UX phase B2: pin for one side. Conditional, so a repeat (or a parallel
   * pin) keeps the first pin time.
   */
  async pin(threadId: string, side: Side, now = new Date()): Promise<void> {
    if (side === "TALENT") {
      await this.prisma.thread.updateMany({
        where: { id: threadId, talentPinnedAt: null },
        data: { talentPinnedAt: now },
      });
    } else {
      await this.prisma.thread.updateMany({
        where: { id: threadId, producerPinnedAt: null },
        data: { producerPinnedAt: now },
      });
    }
  }

  /** UX phase B2: unpin for one side; a no-op when not pinned. */
  async unpin(threadId: string, side: Side): Promise<void> {
    if (side === "TALENT") {
      await this.prisma.thread.updateMany({
        where: { id: threadId, talentPinnedAt: { not: null } },
        data: { talentPinnedAt: null },
      });
    } else {
      await this.prisma.thread.updateMany({
        where: { id: threadId, producerPinnedAt: { not: null } },
        data: { producerPinnedAt: null },
      });
    }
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
          // Bookings and messages phase: ThreadView.lastMessageFrom*.
          fromId: true,
          createdAt: true,
          systemEventType: true,
          systemParams: true,
          // Update 5: a deleted last message previews as the "deleted" line.
          deletedAt: true,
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
        producerProfile: { select: { id: true, companyName: true } },
      },
    },
    // UX phase B2: what a reply's quote needs (toMessageQuote).
    replyTo: {
      select: {
        id: true,
        kind: true,
        body: true,
        fromId: true,
        systemEventType: true,
        systemParams: true,
        from: { select: { role: true } },
        // Update 5: a deleted target quotes the "deleted" line.
        deletedAt: true,
      },
    },
  } as const;

  /** Used by tests + service to assert `kind` is one of MessageKind. */
  static readonly KIND_USER: MessageKind = "USER";
  static readonly KIND_SYSTEM: MessageKind = "SYSTEM";
}

// ---------------------------------------------------------------------------
// Inbox SQL (UX phase B2)
// ---------------------------------------------------------------------------

/**
 * The columns that hold one side's view of a thread. Fixed identifiers
 * only (never request input), spliced in with Prisma.raw.
 */
const SIDE_COLUMNS: Record<
  Side,
  { owner: Prisma.Sql; readAt: Prisma.Sql; pinnedAt: Prisma.Sql }
> = {
  TALENT: {
    owner: Prisma.raw(`"talentId"`),
    readAt: Prisma.raw(`"talentLastReadAt"`),
    pinnedAt: Prisma.raw(`"talentPinnedAt"`),
  },
  PRODUCER: {
    owner: Prisma.raw(`"producerId"`),
    readAt: Prisma.raw(`"producerLastReadAt"`),
    pinnedAt: Prisma.raw(`"producerPinnedAt"`),
  },
};

/**
 * Q1.7 (QA F-09): a talent whose application was rejected is off its
 * thread (404 by id), so the thread is left out of everything that lists,
 * searches, filters or counts the talent's threads. The producer keeps it.
 */
const HIDDEN_FROM_TALENT = "REJECTED" satisfies ApplicationStatus;

/** Conditions on thread `th` for it to show on `side` (UX phase B2). */
/**
 * The inbox's WHERE, minus paging: the viewer's own threads, those their
 * side may see, then the state, status, pinned, unread and search filters.
 * listForUser pages it; countUnreadThreads (Update 5) counts it.
 */
function threadListConditions(
  filter: Omit<ListThreadsForUserFilter, "after" | "limit">,
): Prisma.Sql[] {
  const cols = SIDE_COLUMNS[filter.side];
  const conditions: Prisma.Sql[] = [
    Prisma.sql`th.${cols.owner} = ${filter.profileId}`,
    ...visibleToSide(filter.side),
  ];
  // ARCHIVED threads are, by invariant, always closed — applying the
  // default open-only filter alongside status=ARCHIVED would return an
  // always-empty page. The explicit status filter subsumes the
  // open/closed distinction, so the closedAt narrowing only applies to
  // the non-archived statuses.
  if (
    filter.state !== "all" &&
    filter.status !== ConversationStatuses.Archived
  ) {
    conditions.push(Prisma.sql`th."closedAt" IS NULL`);
  }
  if (filter.status) {
    conditions.push(
      Prisma.sql`th."conversationStatus" = ${filter.status}::"ConversationStatus"`,
    );
  }
  if (filter.pinned) {
    conditions.push(Prisma.sql`th.${cols.pinnedAt} IS NOT NULL`);
  }
  if (filter.unread) {
    conditions.push(
      hasUnreadMessage(filter.side, Prisma.sql`th.${cols.readAt}`),
    );
  }
  if (filter.q) conditions.push(matchesSearch(filter.side, filter.q));
  return conditions;
}

function visibleToSide(side: Side): Prisma.Sql[] {
  if (side !== "TALENT") return [];
  return [
    Prisma.sql`NOT EXISTS (
      SELECT 1 FROM "Application" a
      WHERE a."id" = th."applicationId"
        AND a."status" = ${HIDDEN_FROM_TALENT}::"ApplicationStatus"
    )`,
  ];
}

/**
 * A JS time as the UTC `timestamp` the columns hold, whatever the session's
 * TimeZone setting.
 */
function utcParam(at: Date): Prisma.Sql {
  return Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

/**
 * Message `m` (joined to its sender `f` and addressee `t`) is unread for the
 * viewer on `side` whose read mark is `readAt`: newer than the mark, and a
 * USER message from the other side or a SYSTEM line addressed to the viewer.
 */
function unreadMessage(side: Side, readAt: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`m."createdAt" > ${readAt}
    AND (
      (m."kind" = 'USER' AND f."role"::text IS DISTINCT FROM ${side})
      OR (m."kind" = 'SYSTEM' AND t."role"::text = ${side})
    )`;
}

/** Thread `th` has a message unread for `side` (no mark = all unread). */
function hasUnreadMessage(side: Side, readAtColumn: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1
    FROM "Message" m
    LEFT JOIN "User" f ON f."id" = m."fromId"
    LEFT JOIN "User" t ON t."id" = m."toId"
    WHERE m."threadId" = th."id"
      AND ${unreadMessage(side, Prisma.sql`COALESCE(${readAtColumn}, '-infinity'::timestamp)`)}
  )`;
}

/**
 * Inbox search: a case-insensitive substring (LIKE metacharacters escaped,
 * so "%", "_" and a backslash are literal) of the OTHER person's display
 * name, the project title, the role title, or a USER message's text.
 * Arabic spelling variants match each other: the term and every column are
 * folded the same way (arabic-fold.ts); the message-text match is served by
 * the trigram index on the folded body. SYSTEM lines are left out: they are
 * rendered per reader and language, so their stored text is not what the
 * reader sees.
 */
function matchesSearch(side: Side, q: string): Prisma.Sql {
  const pattern = `%${escapeLikePattern(foldArabic(q))}%`;
  const matches = (column: Prisma.Sql) =>
    Prisma.sql`${foldArabicSql(column)} ILIKE ${pattern}`;
  const otherPersonName =
    side === "TALENT"
      ? Prisma.sql`EXISTS (
          SELECT 1 FROM "ProducerProfile" pp
          WHERE pp."id" = th."producerId"
            AND ${matches(Prisma.sql`pp."companyName"`)}
        )`
      : Prisma.sql`EXISTS (
          SELECT 1 FROM "TalentProfile" tp
          WHERE tp."id" = th."talentId"
            AND ${matches(Prisma.sql`tp."displayName"`)}
        )`;
  return Prisma.sql`(
    ${otherPersonName}
    OR EXISTS (
      SELECT 1
      FROM "Application" a
      JOIN "Role" r ON r."id" = a."roleId"
      JOIN "Project" p ON p."id" = r."projectId"
      WHERE a."id" = th."applicationId"
        AND (
          ${matches(Prisma.sql`r."title"`)}
          OR ${matches(Prisma.sql`p."title"`)}
        )
    )
    OR EXISTS (
      SELECT 1 FROM "Message" m
      WHERE m."threadId" = th."id"
        AND m."kind" = 'USER'
        AND ${matches(Prisma.sql`m."body"`)}
    )
  )`;
}

/**
 * Rows strictly after `after` in the inbox order (pinned first by pin time
 * desc, then lastMessageAt desc, id desc). From a pinned position the rest
 * of the pinned rows and every unpinned row follow; from an unpinned one,
 * only unpinned rows.
 */
function afterPosition(
  cols: (typeof SIDE_COLUMNS)[Side],
  after: ThreadListPosition,
): Prisma.Sql {
  const lastMessageAt = utcParam(after.lastMessageAt);
  if (after.pinnedAt === null) {
    return Prisma.sql`(th.${cols.pinnedAt} IS NULL
      AND (th."lastMessageAt", th."id") < (${lastMessageAt}, ${after.id}))`;
  }
  return Prisma.sql`(th.${cols.pinnedAt} IS NULL
    OR (th.${cols.pinnedAt}, th."lastMessageAt", th."id")
       < (${utcParam(after.pinnedAt)}, ${lastMessageAt}, ${after.id}))`;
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
