import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";

import {
  ConversationStatuses,
  Events,
  MessageKinds,
  ProjectActions,
  type ConversationStatus,
  type EditMessageInput,
  type ListMessagesQuery,
  type ListThreadsQuery,
  type MarkAllThreadsReadResult,
  type MessageCreatedPayload,
  type MessageListResult,
  type MessageView,
  type SendMessageInput,
  type SendMessageResult,
  type ThreadDetailView,
  type ThreadListResult,
  type ThreadUnreadCountResult,
  type ThreadView,
} from "@shared";

import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../common/errors/app-error";
import { isUniqueViolation } from "../../common/errors/prisma-errors";
import {
  MessageDeletedError,
  MessageEditWindowClosedError,
  MessageNotFoundError,
  MessageNotYoursError,
  MessageOnlyContactError,
  ReplyTargetInvalidError,
  ThreadBlockedError,
  ThreadClosedError,
} from "../../common/errors/domain-errors";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";
import {
  cacheKeys,
  UNREAD_CACHE_TTL_SECONDS,
} from "../../infra/cache/cache-keys";
import { CacheService } from "../../infra/cache/cache.service";
import { BookingService } from "../booking/booking.service";
import { ProducerRepository } from "../producer/producer.repository";
import {
  hiddenFromMember,
  ProjectAccessService,
} from "../project-team/project-access.service";
import { TalentRepository } from "../talent/talent.repository";

import {
  sanitizeMessageBody,
  type SanitizationResult,
} from "../../common/anti-leakage/anti-leakage";
import {
  editableSentAfter,
  editWindowEnd,
  isBlocked,
  isModerated,
  toMessageView,
  type MessageWithFromUser,
  toThreadView,
  type MessageViewer,
  type ThreadWithApplicationStatus,
  type ThreadWithEmbeds,
} from "./messaging.mapper";
import { deriveConversation } from "./messaging.conversation";
import { coerceLocale } from "./messaging.system-templates";
import {
  MessagingRepository,
  type MessageChangeTarget,
} from "./messaging.repository";
import {
  decodeThreadListCursor,
  encodeThreadListCursor,
  type ThreadListPosition,
} from "./thread-list-cursor";
import { emitSettled } from "../../common/events/emit-settled";

// =============================================================================
// MessagingService — Sprint 6 aggregate root for per-application chat.
// -----------------------------------------------------------------------------
// Responsibilities:
//   1. Inbox + thread + message list reads (per-viewer projection)
//   2. USER message append (with anti-leakage sanitization + flag, and
//      an optional reply to a USER message of the same thread — UX B2)
//   3. Mark-as-read writes (one thread, or all of them — UX B2), and the
//      per-side pin (UX B2)
//   4. Internal write path for the listener:
//      - upsertThread (called on application.shortlisted)
//      - appendSystemMessage (called on every booking event)
//      - closeThread (called on application.rejected/withdrawn)
//      - setConversationStatus (called on booking transitions —
//        maintains the denormalized Thread.conversationStatus column)
//
// Ownership rule: a thread is visible to exactly two users — the
// application's talent and the application's project's producer. Every
// public method goes through `expectViewerSide()` which resolves the
// caller to TALENT|PRODUCER and rejects on mismatch. UX phase B6: the
// project's team members with MESSAGE read and write on the PRODUCER side
// too, under their own fromId; the read state, inbox and badges stay the
// project producer's (a member's mark-read writes nothing and their view
// of a thread reports no unread). So is the PRODUCER side's pin (UX phase
// B2): a member's pin or unpin writes nothing, and their view shows none.
//
// Closed threads remain readable but reject USER message appends.
// SYSTEM messages can still land (the listener uses a separate write
// path for that).
// =============================================================================

const BODY_PREVIEW_MAX = 80;

export type ViewerSide = "TALENT" | "PRODUCER";

/**
 * Both cached inbox figures for one side (unread messages, and Update 5's
 * chats with something unread), so every write drops them together.
 */
function inboxCountKeys(side: ViewerSide, profileId: string): string[] {
  return [
    cacheKeys.threadUnread(side, profileId),
    cacheKeys.threadUnreadChats(side, profileId),
  ];
}

@Injectable()
export class MessagingService {
  private readonly logger = new Logger(MessagingService.name);

  constructor(
    private readonly repo: MessagingRepository,
    private readonly talents: TalentRepository,
    private readonly producers: ProducerRepository,
    private readonly events: EventEmitter2,
    private readonly bookingService: BookingService,
    private readonly cache: CacheService,
    // UX phase B6: team members on a project's threads.
    private readonly access: ProjectAccessService,
  ) {}

  // ===========================================================================
  // Public REST surface
  // ===========================================================================

  /**
   * Inbox — talent or producer pulls their own threads: pinned first
   * (newest pin first), then newest message first (UX phase B2). The
   * unread / pinned / q filters narrow inside the same visibility.
   */
  async listThreads(
    userId: string,
    query: ListThreadsQuery,
  ): Promise<ThreadListResult> {
    const { side, profileId } = await this.resolveSide(userId);
    const after = await this.listPosition(side, profileId, query.cursor);
    const viewer = await this.viewerFor(userId, side);
    const pinned = query.pinned === "true";
    const listed = await this.repo.listForUser({
      side,
      profileId,
      // UX phase B2 (owner decision): pinned=true on its own lists the pins
      // in every state, closed ones included; an explicit state or status
      // still narrows as for any list.
      state:
        query.state ??
        (pinned && query.status === undefined ? "all" : undefined),
      status: query.status,
      unread: query.unread === "true",
      pinned,
      // Blank (after trimming) = no search.
      q: query.q || undefined,
      after,
      limit: query.limit,
    });
    const hasMore = listed.length > query.limit;
    const page = hasMore ? listed.slice(0, query.limit) : listed;
    const threads = page.map((l) => l.thread);
    const unread = await this.unreadByThread(side, threads);
    const items = threads.map((t) =>
      toThreadView(t, viewer, unread.get(t.id) ?? 0),
    );
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeThreadListCursor(last.position) : null;
    const totalUnreadCount = await this.cachedUnreadCount(side, profileId);
    return { items, totalUnreadCount, nextCursor };
  }

  /**
   * Single thread read — header + counterparty preview, plus the two
   * pieces the thread screen needs to render inline booking actions:
   * the application's lifecycle status (gates the "Send booking offer"
   * affordance) and the application's latest booking (drives the offer
   * card). One extra indexed query via the booking service — the inbox
   * list path deliberately does NOT carry this.
   */
  async getThread(userId: string, threadId: string): Promise<ThreadDetailView> {
    const { thread, side, member } = await this.expectViewerSide(
      userId,
      threadId,
    );
    const booking = await this.bookingService.findLatestViewForApplication(
      thread.applicationId,
      side === "TALENT" ? "talent" : "producer",
    );
    return {
      ...(await this.threadViewFor(userId, thread, side, member)),
      applicationStatus: thread.application.status,
      booking,
    };
  }

  /** Paginated message list within a thread (newest first). */
  async listMessages(
    userId: string,
    threadId: string,
    query: ListMessagesQuery,
  ): Promise<MessageListResult> {
    const { side } = await this.expectViewerSide(userId, threadId);
    const viewer = await this.viewerFor(userId, side);
    const cursorId = decodeCursor(query.cursor)?.id;
    const rows = await this.repo.listMessages({
      threadId,
      cursorId,
      limit: query.limit,
      changedSince: query.changedSince
        ? new Date(query.changedSince)
        : undefined,
    });
    const hasMore = rows.length > query.limit;
    const now = new Date();
    const items = (hasMore ? rows.slice(0, query.limit) : rows).map((m) =>
      toMessageView(m, viewer, userId, now),
    );
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    return { items, nextCursor };
  }

  /**
   * Append a USER message. Body is sanitized first; sanitization report
   * is returned alongside the persisted message so the mobile UI can
   * show a "we removed a phone number" footnote on the sender's bubble.
   */
  async sendMessage(
    userId: string,
    threadId: string,
    input: SendMessageInput,
  ): Promise<SendMessageResult> {
    const { thread, side } = await this.expectViewerSide(userId, threadId);
    // A retried send (same clientMessageId from this sender) answers with the
    // message it already stored, before the guards below: the message was
    // sent, even if the thread closed since.
    const clientMessageId = input.clientMessageId ?? null;
    if (clientMessageId !== null) {
      const replay = await this.replayOf(
        userId,
        side,
        threadId,
        clientMessageId,
        input.body,
      );
      if (replay) return replay;
    }
    assertWritable(thread, side);
    const replyToId = await this.replyTargetOf(
      threadId,
      input.replyToMessageId,
    );
    const { body, flagged, sanitization } = sanitizeForThread(
      thread,
      input.body,
    );

    // Resolve the recipient userId: the OTHER side of the thread. A team
    // member writes on the PRODUCER side, so the talent receives it.
    const fromId = userId;
    const toId =
      side === "TALENT" ? thread.producer.user.id : thread.talent.user.id;

    let message: MessageWithFromUser;
    try {
      message = await this.repo.appendUserMessageInTransaction({
        threadId,
        fromId,
        toId,
        body,
        flagged,
        replyToId,
        clientMessageId,
      });
    } catch (err) {
      // Two copies of the same send raced: the other one stored it first.
      if (clientMessageId !== null && isUniqueViolation(err)) {
        const replay = await this.replayOf(
          userId,
          side,
          threadId,
          clientMessageId,
          input.body,
        );
        if (replay) return replay;
      }
      throw err;
    }
    await this.invalidateThreadUnread(thread.talentId, thread.producerId);
    // Round 4 C1: the thread may have just turned unread for the recipient,
    // which is part of their app-icon badge.
    await this.cache.invalidate(cacheKeys.appBadge(toId));

    // Emit message.created so the notification listener writes a bell row
    // for the recipient. Self-messages would self-notify, so skip when
    // the recipient is the sender (defensive — the thread shouldn't
    // allow it but cheap to guard).
    if (toId !== fromId) {
      const senderDisplayName =
        side === "TALENT"
          ? thread.talent.displayName
          : thread.producer.companyName;
      const payload: MessageCreatedPayload = {
        messageId: message.id,
        threadId,
        applicationId: thread.applicationId,
        fromId,
        recipientUserId: toId,
        bodyPreview: previewOf(body),
        flagged,
        senderDisplayName,
        roleTitle: thread.application.role.title,
        projectTitle: thread.application.role.project.title,
      };
      await emitSettled(this.events, Events.MessageCreated, payload);
    }

    return {
      message: toMessageView(
        message,
        await this.viewerForDeleted(userId, side, message),
        userId,
      ),
      sanitization: sanitizationReport(sanitization),
    };
  }

  /**
   * The answer to a retried send: the sender's message stored under this
   * clientMessageId, or null when there is none. Writes nothing and emits
   * nothing, so a retry never notifies twice. The sanitization report is
   * worked out again from the retry's body (the same text) when the stored
   * copy was flagged. The id used for another thread is a 409.
   */
  private async replayOf(
    userId: string,
    side: ViewerSide,
    threadId: string,
    clientMessageId: string,
    body: string,
  ): Promise<SendMessageResult | null> {
    const existing = await this.repo.findByClientMessageId(
      userId,
      clientMessageId,
    );
    if (!existing) return null;
    if (existing.threadId !== threadId) {
      throw new ConflictError(
        "This clientMessageId was already used for a message in another thread.",
        undefined,
        { reason: "CLIENT_MESSAGE_ID_REUSED" },
      );
    }
    return {
      message: toMessageView(
        existing,
        await this.viewerForDeleted(userId, side, existing),
        userId,
      ),
      sanitization: existing.flagged
        ? sanitizationReport(sanitizeMessageBody(body))
        : null,
    };
  }

  /**
   * Update 5: the sender edits their own USER message within
   * MESSAGE_EDIT_WINDOW_MINUTES of sending it. The new text follows the send
   * rules (sanitized and flagged the same way), and a closed or blocked chat
   * refuses it as a send would. The same text again writes nothing. The
   * conditions are checked again on the locked row as it is written
   * (repo.editOwnMessage), so a race with a delete or the window closing
   * gets the right refusal. No push, no unread change.
   */
  async editMessage(
    userId: string,
    threadId: string,
    messageId: string,
    input: EditMessageInput,
  ): Promise<MessageView> {
    const { thread, side } = await this.expectViewerSide(userId, threadId);
    const target = await this.repo.findMessageForChange(threadId, messageId);
    if (!target) throw new MessageNotFoundError();
    const now = new Date();
    assertEditable(target, userId, now);
    assertWritable(thread, side);
    const { body, flagged } = sanitizeForThread(thread, input.body);
    const viewer = await this.viewerFor(userId, side);
    if (body === target.body) {
      return this.messageViewOf(messageId, viewer, userId, now);
    }
    const updated = await this.repo.editOwnMessage({
      threadId,
      messageId,
      fromId: userId,
      body,
      flagged,
      now,
      sentAfter: editableSentAfter(now),
    });
    if (!updated) {
      // Something changed since the read above (a delete, a moderator's
      // hide): answer for the message as it is now.
      const current = await this.repo.findMessageForChange(threadId, messageId);
      if (!current) throw new MessageNotFoundError();
      assertEditable(current, userId, new Date());
      throw new MessageEditWindowClosedError(
        editWindowEnd(current.createdAt),
        "EXPIRED",
      );
    }
    return toMessageView(updated, viewer, userId, now);
  }

  /**
   * Update 5: the sender deletes their own USER message, at any time and in
   * a closed chat too. Both sides then read it as deleted; its text is kept
   * for reports only (repo.deleteOwnMessage moves it out of `body`). A
   * repeat answers the same view. No push, no unread change.
   */
  async deleteMessage(
    userId: string,
    threadId: string,
    messageId: string,
  ): Promise<MessageView> {
    const { side } = await this.expectViewerSide(userId, threadId);
    const target = await this.repo.findMessageForChange(threadId, messageId);
    if (!target) throw new MessageNotFoundError();
    assertOwnMessage(target, userId);
    const now = new Date();
    if (!target.deletedAt) {
      // False only when a parallel delete won: the result is the same.
      await this.repo.deleteOwnMessage({
        threadId,
        messageId,
        fromId: userId,
        now,
      });
    }
    const viewer = await this.viewerFor(userId, side);
    return this.messageViewOf(messageId, viewer, userId, now);
  }

  /**
   * Update 5: a send's answer is read without a viewer (no locale lookup on
   * the hot path), which is enough for the sender's own fresh text. Only a
   * deleted message, or a reply to one, needs the reader's language for its
   * "deleted" line: then the locale is looked up.
   */
  private async viewerForDeleted(
    userId: string,
    side: ViewerSide,
    message: MessageWithFromUser,
  ): Promise<MessageViewer | null> {
    if (!message.deletedAt && !message.replyTo?.deletedAt) return null;
    return this.viewerFor(userId, side);
  }

  /** Update 5: one message's wire view, read fresh. */
  private async messageViewOf(
    messageId: string,
    viewer: MessageViewer,
    userId: string,
    now: Date,
  ): Promise<MessageView> {
    const message = await this.repo.findMessageView(messageId);
    if (!message) throw new MessageNotFoundError();
    return toMessageView(message, viewer, userId, now);
  }

  /**
   * Mark caller's side as read up to NOW. Idempotent. UX phase B6: a team
   * member's read writes nothing (the PRODUCER side's read state is the
   * project producer's, which drives their inbox and badges).
   */
  async markRead(userId: string, threadId: string): Promise<ThreadView> {
    const { thread, side, member } = await this.expectViewerSide(
      userId,
      threadId,
    );
    if (member) return this.threadViewFor(userId, thread, side, member);
    await this.repo.markRead(threadId, side);
    // The chat's bell rows go read with it, so the notifications list
    // doesn't keep showing messages the reader has seen.
    await this.markChatNotificationsRead(userId, threadId);
    const readerProfileId =
      side === "TALENT" ? thread.talentId : thread.producerId;
    // Round 4 C1: reading the thread also lowers the reader's app-icon
    // badge, which counts unread threads; the app refetches it right after.
    await this.cache.invalidate(
      ...inboxCountKeys(side, readerProfileId),
      cacheKeys.appBadge(userId),
      cacheKeys.notificationUnread(userId),
    );
    // Re-read so the unread count + lastReadAt-derived state are fresh.
    return this.freshThreadView(userId, threadId, side);
  }

  /**
   * UX phase B2: mark every thread the caller can list (open and closed)
   * read on their side, in one statement. Answers how many had something
   * unread. Drops the caller's thread count and app-icon badge, as a
   * single mark-read does.
   */
  async markAllRead(userId: string): Promise<MarkAllThreadsReadResult> {
    const { side, profileId } = await this.resolveSide(userId);
    const count = await this.repo.markAllRead(side, profileId);
    await this.markChatNotificationsRead(userId, null);
    await this.cache.invalidate(
      ...inboxCountKeys(side, profileId),
      cacheKeys.appBadge(userId),
      cacheKeys.notificationUnread(userId),
    );
    return { count };
  }

  /**
   * The reader's own MESSAGE_RECEIVED bell rows for the thread (or all
   * threads) go read with the chat. Best effort: the chat is already marked
   * read, so a failure here is logged and the rows stay unread, as before.
   */
  private async markChatNotificationsRead(
    userId: string,
    threadId: string | null,
  ): Promise<void> {
    try {
      await this.repo.markChatNotificationsRead(userId, threadId);
    } catch (err) {
      this.logger.warn(
        `Chat bell rows not marked read for user ${userId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * UX phase B2: pin the thread for the caller's side only. Idempotent: a
   * repeat keeps the first pin time. Any thread the caller can open can be
   * pinned, closed and blocked ones included. UX phase B6: a team member's
   * pin writes nothing (the PRODUCER side's pin is the project producer's).
   */
  async pin(userId: string, threadId: string): Promise<ThreadView> {
    const { side, member } = await this.expectViewerSide(userId, threadId);
    if (!member) await this.repo.pin(threadId, side);
    return this.freshThreadView(userId, threadId, side, member);
  }

  /** UX phase B2: unpin for the caller's side; idempotent. */
  async unpin(userId: string, threadId: string): Promise<ThreadView> {
    const { side, member } = await this.expectViewerSide(userId, threadId);
    if (!member) await this.repo.unpin(threadId, side);
    return this.freshThreadView(userId, threadId, side, member);
  }

  /** Total unread across all open threads — drives the messages-tab badge. */
  async unreadCount(userId: string): Promise<ThreadUnreadCountResult> {
    const { side, profileId } = await this.resolveSide(userId);
    const totalUnreadCount = await this.cachedUnreadCount(side, profileId);
    return { totalUnreadCount };
  }

  /**
   * Update 5: the Messages tab number, chats with at least one unread
   * message, for one side's profile (the caller resolves it). It is the
   * inbox's `unread=true` list, counted (MessagingRepository.
   * countUnreadThreads shares its conditions), so the number always matches
   * what that list shows. Cache-aside like `unreadCount`, and dropped with
   * it on every append, read and open/close.
   */
  unreadChatCount(side: ViewerSide, profileId: string): Promise<number> {
    return this.cache.getOrSet(
      cacheKeys.threadUnreadChats(side, profileId),
      UNREAD_CACHE_TTL_SECONDS,
      () => this.repo.countUnreadThreads(side, profileId),
    );
  }

  // ===========================================================================
  // Internal write path — called by MessagingListener
  // ===========================================================================

  /**
   * Idempotent thread create. Listener calls on every
   * application.shortlisted; safe to fire on re-shortlist (the unique
   * constraint on Thread.applicationId routes through to upsert).
   */
  async ensureThreadForApplication(args: {
    applicationId: string;
    talentId: string;
    producerId: string;
  }): Promise<{ id: string; created: boolean } | null> {
    const existing = await this.repo.findByApplicationId(args.applicationId);
    if (existing) {
      // Re-open if it was closed (e.g. talent withdrew, then re-applied
      // via a future re-apply path — Sprint 4 doesn't allow this yet
      // but the listener stays correct if it ever does).
      return { id: existing.id, created: false };
    }
    // No new conversation between blocked parties (null = no thread).
    const talent = await this.talents.findById(args.talentId);
    if (talent?.blockedProducers?.includes(args.producerId)) return null;
    const thread = await this.repo.upsertThread({
      applicationId: args.applicationId,
      talentId: args.talentId,
      producerId: args.producerId,
    });
    return { id: thread.id, created: true };
  }

  /**
   * Append a SYSTEM message. Listener resolves the thread + recipient
   * and passes them in; this method is a thin wrapper that exists for
   * symmetry with sendMessage and to keep all writes funnelling through
   * the service layer (so future telemetry hooks work uniformly).
   */
  async appendSystemMessage(args: {
    threadId: string;
    toId: string;
    body: string;
    systemEventType: string;
    systemParams?: Readonly<Record<string, string | undefined>>;
    bookingId?: string;
  }): Promise<void> {
    await this.repo.appendSystemMessageInTransaction(args);
    // The line is unread for its addressee in the Messages tab, so the
    // thread counts drop below. The app-icon badge never counts SYSTEM lines
    // (round 4 C1: their event counts through its bell row, and that write
    // drops the badge), so it is left alone here.
    const participants = await this.repo.findParticipants(args.threadId);
    if (participants) {
      await this.invalidateThreadUnread(
        participants.talentId,
        participants.producerId,
      );
    }
  }

  /**
   * Soft-close a thread — listener calls on application terminal
   * events (rejected/withdrawn). The repository stamps
   * conversationStatus = ARCHIVED in the same write: a closed thread is
   * by definition archived, the two markers never diverge. Closing
   * removes the thread's messages from the unread total (the count
   * query only scans open threads), so both badges are invalidated.
   */
  async closeThreadForApplication(applicationId: string): Promise<void> {
    const thread = await this.repo.findByApplicationId(applicationId);
    if (!thread || thread.closedAt !== null) return;
    await this.repo.closeThread(thread.id);
    await this.invalidateOpenStateChange(thread.talentId, thread.producerId);
  }

  /**
   * Block (QA 2026-11-02): close every open thread between a talent and a
   * producer. Called by the listener on talent.blocked_producer. Since round
   * 4 set 3 the block's own transaction has already closed them
   * (`closedByBlock`), so this closes any opened since and drops both sides'
   * counts and badges, which only an after-commit step may do. Reads and
   * sends are also guarded at request time (isBlocked), so a missed event
   * can never leave a blocked pair able to message.
   */
  async closeThreadsBetween(
    talentId: string,
    producerId: string,
    closedByBlock = 0,
  ): Promise<void> {
    const closed = await this.repo.closeOpenBetween(talentId, producerId);
    if (closed + closedByBlock > 0)
      await this.invalidateOpenStateChange(talentId, producerId);
  }

  /**
   * QA 2026-11-02: bring the thread in line with the committed booking state
   * (see messaging.conversation.ts). Called by the listener on every booking
   * event instead of applying a per-event transition, so out-of-order events
   * can no longer leave a live offer next to a closed thread. Returns TRUE
   * when this call moved the thread INTO CONFIRMED — the cue for the
   * contact.revealed notice, which must appear once and only on a thread
   * both sides can write in.
   */
  async syncConversationWithBooking(applicationId: string): Promise<boolean> {
    const result = await this.repo.syncConversation(
      applicationId,
      deriveConversation,
    );
    if (!result) return false;
    if (result.before.open !== result.after.open) {
      const participants = await this.repo.findParticipants(result.threadId);
      if (participants) {
        await this.invalidateOpenStateChange(
          participants.talentId,
          participants.producerId,
        );
      }
    }
    return (
      result.after.open &&
      result.after.status === ConversationStatuses.Confirmed &&
      result.before.status !== ConversationStatuses.Confirmed
    );
  }

  /**
   * Conversation-status transition — listener calls on booking events.
   * Returns TRUE only when a write actually happened, so callers can
   * gate follow-up effects (the `contact.revealed` notice must never
   * land on a thread whose CONFIRMED transition was refused).
   *
   * Guard rules (the repository persists blindly; policy lives here):
   *
   *   - No thread for the application → no-op (booking without a
   *     shortlist thread shouldn't happen; stay silent like the
   *     narration path).
   *   - Thread already closed → only ARCHIVED may still be stamped
   *     (idempotent re-archive, e.g. cancelled fired after the
   *     application close path already ran). PENDING/CONFIRMED must
   *     NOT land on a closed thread — a closed conversation never
   *     returns to an active status (reopening is its own explicit
   *     path, see reopenForNewOffer).
   *   - `opts.onlyIfConfirmed` applies the transition only when the
   *     thread is currently CONFIRMED. Used by booking.cancelled:
   *     cancel-after-accept archives (raw contact details already
   *     flowed), but cancel-from-ISSUED is the booking module's
   *     prescribed correct-and-reissue step — the thread stays open
   *     and PENDING, exactly like a decline.
   *   - `opts.close` stamps closedAt in the same write, but never
   *     re-stamps an existing closedAt (first close wins — the paper
   *     trail keeps the original closure time). Closing invalidates
   *     both unread badges (closed threads leave the count query).
   */
  async setConversationStatus(
    applicationId: string,
    status: ConversationStatus,
    opts?: { close?: boolean; onlyIfConfirmed?: boolean },
  ): Promise<boolean> {
    const thread = await this.repo.findByApplicationId(applicationId);
    if (!thread) return false;
    const isClosed = thread.closedAt !== null;
    if (isClosed && status !== ConversationStatuses.Archived) return false;
    if (
      opts?.onlyIfConfirmed === true &&
      thread.conversationStatus !== ConversationStatuses.Confirmed
    ) {
      return false;
    }
    const close = opts?.close === true && !isClosed;
    await this.repo.setConversationStatus(thread.id, status, { close });
    if (close) {
      await this.invalidateOpenStateChange(thread.talentId, thread.producerId);
    }
    return true;
  }

  /**
   * A fresh offer (booking.issued) on a still-SHORTLISTED application
   * reopens a thread that was archived by BOOKING lifecycle — i.e. a
   * cancel-after-accept whose producer then re-issues. Application-
   * terminal closes never reopen: rejected/withdrawn applications are
   * no longer SHORTLISTED, so the guard filters them structurally.
   * Reopening returns the thread to PENDING — redaction resumes for
   * all new messages (historical bubbles are immutable either way).
   */
  async reopenForNewOffer(applicationId: string): Promise<void> {
    const thread = await this.repo.findByApplicationId(applicationId);
    if (!thread || thread.closedAt === null) return;
    if (thread.application.status !== "SHORTLISTED") return;
    await this.repo.reopenThread(thread.id);
    await this.invalidateOpenStateChange(thread.talentId, thread.producerId);
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /** The reader's side + language, for per-viewer projection. */
  private async viewerFor(
    userId: string,
    side: ViewerSide,
  ): Promise<MessageViewer> {
    return {
      side,
      locale: coerceLocale(await this.repo.findUserLocale(userId)),
    };
  }

  private unreadByThread(
    side: ViewerSide,
    threads: readonly ThreadWithEmbeds[],
  ): Promise<Map<string, number>> {
    return this.repo.countUnreadByThread(
      side,
      threads.map((t) => ({
        id: t.id,
        readAt: side === "TALENT" ? t.talentLastReadAt : t.producerLastReadAt,
      })),
    );
  }

  private async threadViewFor(
    userId: string,
    thread: ThreadWithEmbeds,
    side: ViewerSide,
    member = false,
  ): Promise<ThreadView> {
    const viewer = await this.viewerFor(userId, side);
    // UX phase B6: the unread count and (UX phase B2) the pin are the
    // project producer's; a team member is never shown them.
    if (member) {
      return toThreadView({ ...thread, producerPinnedAt: null }, viewer, 0);
    }
    const unread = await this.unreadByThread(side, [thread]);
    return toThreadView(thread, viewer, unread.get(thread.id) ?? 0);
  }

  /** The thread re-read after a write on it, from the writer's side. */
  private async freshThreadView(
    userId: string,
    threadId: string,
    side: ViewerSide,
    member = false,
  ): Promise<ThreadView> {
    const refreshed = await this.repo.findById(threadId);
    if (!refreshed) throw new NotFoundError("Thread not found");
    return this.threadViewFor(userId, refreshed, side, member);
  }

  /**
   * UX phase B2: where the next inbox page starts. A position cursor names
   * it; a cursor minted before B2 (`{id}` alone) is resolved from that
   * thread's current position, and is 400 when it is not the caller's.
   */
  private async listPosition(
    side: ViewerSide,
    profileId: string,
    cursor: string | undefined,
  ): Promise<ThreadListPosition | undefined> {
    const decoded = decodeThreadListCursor(cursor);
    if (!decoded) return undefined;
    if (decoded.kind === "POSITION") return decoded.position;
    const position = await this.repo.findListPosition(
      side,
      profileId,
      decoded.id,
    );
    if (!position) throw new ValidationError("Invalid pagination cursor");
    return position;
  }

  /**
   * UX phase B2: the message a send replies to, checked against this
   * thread. Only a USER message of the same thread qualifies; an unknown id
   * and another thread's message get the same answer.
   */
  private async replyTargetOf(
    threadId: string,
    replyToMessageId: string | null | undefined,
  ): Promise<string | undefined> {
    if (!replyToMessageId) return undefined;
    const target = await this.repo.findMessageInThread(
      threadId,
      replyToMessageId,
    );
    if (!target) throw new ReplyTargetInvalidError("NOT_IN_THREAD");
    if (target.kind !== MessageKinds.User) {
      throw new ReplyTargetInvalidError("SYSTEM_MESSAGE");
    }
    return target.id;
  }

  /**
   * Unread badge served cache-aside — polled by the messages tab and
   * inbox on every focus, so a 30s cache absorbs almost all of it.
   * Every message append / mark-read above invalidates both sides.
   */
  private cachedUnreadCount(
    side: ViewerSide,
    profileId: string,
  ): Promise<number> {
    return this.cache.getOrSet(
      cacheKeys.threadUnread(side, profileId),
      UNREAD_CACHE_TTL_SECONDS,
      () => this.repo.countUnreadForUser(side, profileId),
    );
  }

  /**
   * A message append changes the recipient's count; invalidating both
   * sides is one DEL and saves callers from tracking message direction.
   */
  private invalidateThreadUnread(
    talentId: string,
    producerId: string,
  ): Promise<void> {
    return this.cache.invalidate(
      ...inboxCountKeys("TALENT", talentId),
      ...inboxCountKeys("PRODUCER", producerId),
    );
  }

  /**
   * A thread opened or closed. Both sides' thread counts change, and so do
   * both participants' app-icon badges, which count open threads with an
   * unread chat message (round 4 C1). The user ids cost two primary-key
   * reads on these rare transitions; if that lookup fails the thread counts
   * are still dropped and the badge settles within its cache TTL.
   */
  private async invalidateOpenStateChange(
    talentId: string,
    producerId: string,
  ): Promise<void> {
    const badgeKeys: string[] = [];
    try {
      const users = await this.repo.findParticipantUserIds(
        talentId,
        producerId,
      );
      for (const id of [users.talentUserId, users.producerUserId]) {
        if (id) badgeKeys.push(cacheKeys.appBadge(id));
      }
    } catch (err) {
      this.logger.warn(
        `Badge cache not dropped for talent ${talentId} / producer ${producerId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    await this.cache.invalidate(
      ...inboxCountKeys("TALENT", talentId),
      ...inboxCountKeys("PRODUCER", producerId),
      ...badgeKeys,
    );
  }

  /**
   * Resolve the actor's role + profile id. Talents resolve via
   * TalentRepository, producers via ProducerRepository. We don't know
   * which side a userId is until we look — start with talent then fall
   * back to producer. Throws ForbiddenError if neither lookup matches.
   */
  private async resolveSide(
    userId: string,
  ): Promise<{ side: ViewerSide; profileId: string }> {
    const talent = await this.talents.findByUserId(userId);
    if (talent) return { side: "TALENT", profileId: talent.id };
    const producer = await this.producers.findByUserId(userId);
    if (producer) return { side: "PRODUCER", profileId: producer.id };
    throw new ForbiddenError("Profile required");
  }

  /**
   * Load thread + verify the actor is one of its two participants or (UX
   * phase B6) a team member of its project with MESSAGE (`member` true).
   * Returns 404 (not 403) on mismatch so we don't leak the existence
   * of someone else's thread id, and for a team member whose own producer
   * profile the talent blocked; 403 PROJECT_PERMISSION_DENIED for a team
   * member whose permission does not allow messaging.
   */
  private async expectViewerSide(
    userId: string,
    threadId: string,
  ): Promise<{
    thread: ThreadWithApplicationStatus;
    side: ViewerSide;
    member: boolean;
  }> {
    const { side, profileId } = await this.resolveSide(userId);
    const thread = await this.repo.findById(threadId);
    if (!thread) throw new NotFoundError("Thread not found");
    if (side === "PRODUCER" && thread.producerId !== profileId) {
      await this.access.check(
        userId,
        profileId,
        thread.application.role.project,
        ProjectActions.MESSAGE,
        "Thread not found",
      );
      if (
        hiddenFromMember(
          thread.talent.blockedProducers ?? [],
          profileId,
          thread.producerId,
        )
      ) {
        throw new NotFoundError("Thread not found");
      }
      return { thread, side, member: true };
    }
    if (side === "TALENT" && thread.talentId !== profileId) {
      throw new NotFoundError("Thread not found");
    }
    // Q1.7 (QA F-09): a rejected talent is off the thread entirely — 404,
    // not a read-only archive they can keep opening by id.
    if (side === "TALENT" && thread.application.status === "REJECTED") {
      throw new NotFoundError("Thread not found");
    }
    return { thread, side, member: false };
  }
}

// ---------------------------------------------------------------------------
// Module-private helpers
// ---------------------------------------------------------------------------

/**
 * Whether the viewer may write into the thread now (send, or Update 5's
 * edit). A block silences the thread in both directions. Checked before the
 * closed guard so the talent learns WHY they cannot write. The producer gets
 * the answer any closed thread gives (round 4 simplification 02: the block
 * is never revealed to them).
 */
function assertWritable(thread: ThreadWithEmbeds, side: ViewerSide): void {
  if (isBlocked(thread)) {
    if (side === "PRODUCER") {
      throw new ThreadClosedError(
        "This thread is closed — no new messages can be sent.",
      );
    }
    throw new ThreadBlockedError(
      "Messaging is not available between these accounts.",
    );
  }
  if (thread.closedAt !== null) {
    throw new ThreadClosedError(
      "This thread is closed — no new messages can be sent.",
    );
  }
}

/**
 * The text to store for a send (or Update 5's edit) in this thread, with its
 * flag and the sender's sanitization report.
 *
 * Redaction policy — conversationStatus is the single gate:
 *   PENDING   → sanitize + flag: contact details stay
 *               platform-mediated until a booking is accepted.
 *   CONFIRMED → skip sanitization entirely: store the raw body,
 *               never flag, return no sanitization report. The
 *               accepted booking already revealed contact details
 *               (see the contact.revealed SYSTEM message), so
 *               masking here would only sabotage coordination.
 *   ARCHIVED  → unreachable: archiving always sets closedAt, and
 *               the closed-thread guard (assertWritable) rejects first.
 * Cancel-after-accept archives the thread (read-only), so
 * re-redaction is structurally impossible; a declined offer returns
 * the thread to PENDING and redaction resumes on the next send.
 */
function sanitizeForThread(
  thread: ThreadWithEmbeds,
  raw: string,
): {
  body: string;
  flagged: boolean;
  sanitization: SanitizationResult | null;
} {
  const sanitization =
    thread.conversationStatus === ConversationStatuses.Confirmed
      ? null
      : sanitizeMessageBody(raw);
  if (sanitization) {
    // Edge case: the entire body was leakage. After sanitization the
    // body is just placeholder(s); sending it would render as
    // "[hidden]" alone with no actual content. Reject so the user
    // gets a clear "type something else" signal instead of a
    // mysterious empty bubble. (Skipped on CONFIRMED — the raw body
    // already passed the schema's non-empty check.)
    const residual = sanitization.body.replace(/\[hidden\]/g, "").trim();
    if (residual.length === 0) {
      throw new MessageOnlyContactError(
        "Message has no content after removing contact details.",
      );
    }
  }
  return {
    body: sanitization ? sanitization.body : raw,
    flagged: sanitization ? sanitization.detected.length > 0 : false,
    sanitization,
  };
}

/**
 * Update 5: only the sender can edit or delete, and only a USER message
 * (a SYSTEM line has no sender to do it).
 */
function assertOwnMessage(target: MessageChangeTarget, userId: string): void {
  if (target.kind !== MessageKinds.User || target.fromId !== userId) {
    throw new MessageNotYoursError();
  }
}

/**
 * Update 5: the sender's own message, not deleted, not hidden by a
 * moderator, and still inside its edit window at `now`.
 */
function assertEditable(
  target: MessageChangeTarget,
  userId: string,
  now: Date,
): void {
  assertOwnMessage(target, userId);
  if (target.deletedAt) throw new MessageDeletedError();
  const end = editWindowEnd(target.createdAt);
  if (isModerated(target)) {
    throw new MessageEditWindowClosedError(end, "MODERATED");
  }
  if (end.getTime() <= now.getTime()) {
    throw new MessageEditWindowClosedError(end, "EXPIRED");
  }
}

/** The sender's footnote data: what was hidden, or null for a clean body. */
function sanitizationReport(
  sanitization: SanitizationResult | null,
): SendMessageResult["sanitization"] {
  return sanitization && sanitization.detected.length > 0
    ? { detected: [...sanitization.detected], blocked: sanitization.blocked }
    : null;
}

function previewOf(body: string): string {
  if (body.length <= BODY_PREVIEW_MAX) return body;
  return body.slice(0, BODY_PREVIEW_MAX - 1) + "…";
}

// Re-exports so the listener can construct system-message bodies
// without importing from messaging.repository directly.
export const MESSAGE_KINDS = MessageKinds;
