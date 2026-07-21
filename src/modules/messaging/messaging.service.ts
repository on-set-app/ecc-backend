import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import {
  Events,
  MessageKinds,
  type ListMessagesQuery,
  type ListThreadsQuery,
  type MessageCreatedPayload,
  type MessageListResult,
  type SendMessageInput,
  type SendMessageResult,
  type ThreadDetailView,
  type ThreadListResult,
  type ThreadUnreadCountResult,
  type ThreadView,
} from '@shared';

import { ForbiddenError, NotFoundError } from '../../common/errors/app-error';
import { ThreadClosedError } from '../../common/errors/domain-errors';
import { decodeCursor, encodeCursor } from '../../common/pagination/cursor';
import { cacheKeys, UNREAD_CACHE_TTL_SECONDS } from '../../infra/redis/cache-keys';
import { CacheService } from '../../infra/redis/cache.service';
import { BookingService } from '../booking/booking.service';
import { ProducerRepository } from '../producer/producer.repository';
import { TalentRepository } from '../talent/talent.repository';

import { sanitizeMessageBody } from './anti-leakage';
import {
  toMessageView,
  toThreadView,
  type ThreadWithApplicationStatus,
} from './messaging.mapper';
import { MessagingRepository } from './messaging.repository';

// =============================================================================
// MessagingService — Sprint 6 aggregate root for per-application chat.
// -----------------------------------------------------------------------------
// Responsibilities:
//   1. Inbox + thread + message list reads (per-viewer projection)
//   2. USER message append (with anti-leakage sanitization + flag)
//   3. Mark-as-read writes
//   4. Internal write path for the listener:
//      - upsertThread (called on application.shortlisted)
//      - appendSystemMessage (called on every booking event)
//      - closeThread (called on application.rejected/withdrawn)
//
// Ownership rule: a thread is visible to exactly two users — the
// application's talent and the application's project's producer. Every
// public method goes through `expectViewerSide()` which resolves the
// caller to TALENT|PRODUCER and rejects on mismatch.
//
// Closed threads remain readable but reject USER message appends.
// SYSTEM messages can still land (the listener uses a separate write
// path for that).
// =============================================================================

const BODY_PREVIEW_MAX = 80;

export type ViewerSide = 'TALENT' | 'PRODUCER';

@Injectable()
export class MessagingService {
  constructor(
    private readonly repo: MessagingRepository,
    private readonly talents: TalentRepository,
    private readonly producers: ProducerRepository,
    private readonly events: EventEmitter2,
    private readonly bookingService: BookingService,
    private readonly cache: CacheService,
  ) {}

  // ===========================================================================
  // Public REST surface
  // ===========================================================================

  /** Inbox — talent or producer pulls all their threads, newest first. */
  async listThreads(
    userId: string,
    query: ListThreadsQuery,
  ): Promise<ThreadListResult> {
    const { side, profileId } = await this.resolveSide(userId);
    const cursorId = decodeCursor(query.cursor)?.id;
    const rows = await this.repo.listForUser({
      side,
      profileId,
      state: query.state,
      cursorId,
      limit: query.limit,
    });
    const hasMore = rows.length > query.limit;
    const items = (hasMore ? rows.slice(0, query.limit) : rows).map((r) =>
      toThreadView(r, side),
    );
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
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
  async getThread(
    userId: string,
    threadId: string,
  ): Promise<ThreadDetailView> {
    const { thread, side } = await this.expectViewerSide(userId, threadId);
    const booking = await this.bookingService.findLatestViewForApplication(
      thread.applicationId,
    );
    return {
      ...toThreadView(thread, side),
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
    await this.expectViewerSide(userId, threadId);
    const cursorId = decodeCursor(query.cursor)?.id;
    const rows = await this.repo.listMessages({
      threadId,
      cursorId,
      limit: query.limit,
    });
    const hasMore = rows.length > query.limit;
    const items = (hasMore ? rows.slice(0, query.limit) : rows).map(
      toMessageView,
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
    if (thread.closedAt !== null) {
      throw new ThreadClosedError(
        'This thread is closed — no new messages can be sent.',
      );
    }

    const sanitization = sanitizeMessageBody(input.body);
    // Edge case: the entire body was leakage. After sanitization the
    // body is just placeholder(s); sending it would render as
    // "[hidden]" alone with no actual content. Reject so the user
    // gets a clear "type something else" signal instead of a
    // mysterious empty bubble.
    const residual = sanitization.body.replace(/\[hidden\]/g, '').trim();
    if (residual.length === 0) {
      throw new ThreadClosedError(
        'Message has no content after removing contact details.',
      );
    }

    // Resolve the recipient userId: the OTHER side of the thread.
    const fromId = userId;
    const toId =
      side === 'TALENT' ? thread.producer.user.id : thread.talent.user.id;

    const message = await this.repo.appendUserMessageInTransaction({
      threadId,
      fromId,
      toId,
      body: sanitization.body,
      flagged: sanitization.detected.length > 0,
    });
    await this.invalidateThreadUnread(thread.talentId, thread.producerId);

    // Emit message.created so the notification listener writes a bell row
    // for the recipient. Self-messages would self-notify, so skip when
    // the recipient is the sender (defensive — the thread shouldn't
    // allow it but cheap to guard).
    if (toId !== fromId) {
      const senderDisplayName =
        side === 'TALENT'
          ? thread.talent.displayName
          : thread.producer.companyName;
      const payload: MessageCreatedPayload = {
        messageId: message.id,
        threadId,
        applicationId: thread.applicationId,
        fromId,
        recipientUserId: toId,
        bodyPreview: previewOf(sanitization.body),
        flagged: sanitization.detected.length > 0,
        senderDisplayName,
        roleTitle: thread.application.role.title,
        projectTitle: thread.application.role.project.title,
      };
      this.events.emit(Events.MessageCreated, payload);
    }

    return {
      message: toMessageView(message),
      sanitization:
        sanitization.detected.length > 0
          ? {
              detected: [...sanitization.detected],
              blocked: sanitization.blocked,
            }
          : null,
    };
  }

  /** Mark caller's side as read up to NOW. Idempotent. */
  async markRead(userId: string, threadId: string): Promise<ThreadView> {
    const { thread, side } = await this.expectViewerSide(userId, threadId);
    await this.repo.markRead(threadId, side);
    const readerProfileId =
      side === 'TALENT' ? thread.talentId : thread.producerId;
    await this.cache.invalidate(cacheKeys.threadUnread(side, readerProfileId));
    // Re-read so the unread count + lastReadAt-derived state are fresh.
    const refreshed = await this.repo.findById(threadId, side);
    if (!refreshed) throw new NotFoundError('Thread not found');
    return toThreadView(refreshed, side);
  }

  /** Total unread across all open threads — drives the messages-tab badge. */
  async unreadCount(userId: string): Promise<ThreadUnreadCountResult> {
    const { side, profileId } = await this.resolveSide(userId);
    const totalUnreadCount = await this.cachedUnreadCount(side, profileId);
    return { totalUnreadCount };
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
  }): Promise<{ id: string; created: boolean }> {
    const existing = await this.repo.findByApplicationId(args.applicationId);
    if (existing) {
      // Re-open if it was closed (e.g. talent withdrew, then re-applied
      // via a future re-apply path — Sprint 4 doesn't allow this yet
      // but the listener stays correct if it ever does).
      return { id: existing.id, created: false };
    }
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
    bookingId?: string;
  }): Promise<void> {
    await this.repo.appendSystemMessageInTransaction(args);
    const participants = await this.repo.findParticipants(args.threadId);
    if (participants) {
      await this.invalidateThreadUnread(
        participants.talentId,
        participants.producerId,
      );
    }
  }

  /** Soft-close a thread — listener calls on application terminal events. */
  async closeThreadForApplication(applicationId: string): Promise<void> {
    const thread = await this.repo.findByApplicationId(applicationId);
    if (!thread || thread.closedAt !== null) return;
    await this.repo.closeThread(thread.id);
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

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
      cacheKeys.threadUnread('TALENT', talentId),
      cacheKeys.threadUnread('PRODUCER', producerId),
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
    if (talent) return { side: 'TALENT', profileId: talent.id };
    const producer = await this.producers.findByUserId(userId);
    if (producer) return { side: 'PRODUCER', profileId: producer.id };
    throw new ForbiddenError('Profile required');
  }

  /**
   * Load thread + verify the actor is one of its two participants.
   * Returns 404 (not 403) on mismatch so we don't leak the existence
   * of someone else's thread id.
   */
  private async expectViewerSide(
    userId: string,
    threadId: string,
  ): Promise<{
    thread: ThreadWithApplicationStatus & { _count: { messages: number } };
    side: ViewerSide;
  }> {
    const { side, profileId } = await this.resolveSide(userId);
    const thread = await this.repo.findById(threadId, side);
    if (!thread) throw new NotFoundError('Thread not found');
    const ownsThread =
      side === 'TALENT'
        ? thread.talentId === profileId
        : thread.producerId === profileId;
    if (!ownsThread) throw new NotFoundError('Thread not found');
    return { thread, side };
  }
}

// ---------------------------------------------------------------------------
// Module-private helpers
// ---------------------------------------------------------------------------

function previewOf(body: string): string {
  if (body.length <= BODY_PREVIEW_MAX) return body;
  return body.slice(0, BODY_PREVIEW_MAX - 1) + '…';
}

// Re-exports so the listener can construct system-message bodies
// without importing from messaging.repository directly.
export const MESSAGE_KINDS = MessageKinds;
