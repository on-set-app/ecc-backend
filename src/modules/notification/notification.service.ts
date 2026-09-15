import { Injectable } from "@nestjs/common";

import type {
  ListNotificationsQuery,
  NotificationListResult,
  NotificationView,
  UnreadCountResult,
} from "@shared";
import {
  NotificationSubjectTypeValues,
  type NotificationSubjectType,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";
import {
  cacheKeys,
  UNREAD_CACHE_TTL_SECONDS,
} from "../../infra/redis/cache-keys";
import { CacheService } from "../../infra/redis/cache.service";

import {
  NotificationRepository,
  type CreateNotificationData,
} from "./notification.repository";

import type { Notification } from "@prisma/client";

// =============================================================================
// NotificationService — orchestrates the user-facing notification feed.
// -----------------------------------------------------------------------------
// Three responsibilities:
//   1. List + read tracking for the user (called from REST endpoints)
//   2. Persist new notifications (called from NotificationListener which
//      subscribes to domain events)
//   3. Bulk read-tracking + unread count for the bell badge
//
// The listener calls `record()` which does NO authorization — by the time
// an event fires, the upstream module already validated the actor. The
// REST surface (`list`, `markAsRead`, `markAllAsRead`) does enforce
// ownership via NotificationRepository.findByIdForUser.
// =============================================================================

@Injectable()
export class NotificationService {
  constructor(
    private readonly repo: NotificationRepository,
    private readonly cache: CacheService,
  ) {}

  // ===========================================================================
  // REST surface (called by NotificationController)
  // ===========================================================================

  async list(
    userId: string,
    query: ListNotificationsQuery,
  ): Promise<NotificationListResult> {
    const cursorId = decodeCursor(query.cursor)?.id;
    const rows = await this.repo.listForUser(userId, {
      unreadOnly: query.unread === true,
      cursorId,
      limit: query.limit,
    });
    const hasMore = rows.length > query.limit;
    const items = (hasMore ? rows.slice(0, query.limit) : rows).map(
      toNotificationView,
    );
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    // Always return the canonical unread count regardless of the
    // unread=true filter — the bell badge reads from this field on every
    // list response so the bullet stays in sync without a second round-
    // trip.
    const unreadCount = await this.cachedUnreadCount(userId);
    return { items, unreadCount, nextCursor };
  }

  async unreadCount(userId: string): Promise<UnreadCountResult> {
    const unreadCount = await this.cachedUnreadCount(userId);
    return { unreadCount };
  }

  async markAsRead(userId: string, id: string): Promise<NotificationView> {
    // Ownership check first — never act on someone else's row.
    const existing = await this.repo.findByIdForUser(id, userId);
    if (!existing) throw new NotFoundError("Notification not found");
    if (existing.readAt !== null) {
      // Already read → return existing (idempotent). Mobile clients can
      // hit this on stale cache flush without provoking a 4xx.
      return toNotificationView(existing);
    }
    const updated = await this.repo.markAsRead(id);
    if (!updated) {
      // Race: another request flipped it just now. Return current state.
      const refetched = await this.repo.findByIdForUser(id, userId);
      if (!refetched) throw new NotFoundError("Notification not found");
      return toNotificationView(refetched);
    }
    await this.cache.invalidate(cacheKeys.notificationUnread(userId));
    return toNotificationView(updated);
  }

  async markAllAsRead(userId: string): Promise<{ updatedCount: number }> {
    const updatedCount = await this.repo.markAllAsRead(userId);
    await this.cache.invalidate(cacheKeys.notificationUnread(userId));
    return { updatedCount };
  }

  // ===========================================================================
  // Internal write path (called by NotificationListener)
  // ===========================================================================

  async record(data: CreateNotificationData): Promise<NotificationView> {
    const created = await this.repo.create(data);
    await this.cache.invalidate(cacheKeys.notificationUnread(data.userId));
    return toNotificationView(created);
  }

  /**
   * The bell badge is polled by every active client; the count is served
   * from a short-TTL cache and invalidated on every write above so the
   * badge stays fresh without a per-poll DB hit.
   */
  private cachedUnreadCount(userId: string): Promise<number> {
    return this.cache.getOrSet(
      cacheKeys.notificationUnread(userId),
      UNREAD_CACHE_TTL_SECONDS,
      () => this.repo.countUnread(userId),
    );
  }
}

// ---------------------------------------------------------------------------
// Mapper kept inline because Notification rows have no joined relations.
// ---------------------------------------------------------------------------

function toNotificationView(row: Notification): NotificationView {
  // Defensive narrowing: subjectType in the DB is a free-form string, but
  // the API contract restricts it to NotificationSubjectTypeValues. If a
  // listener wrote something unexpected we still surface it as 'application'
  // so the mobile client doesn't choke on validation.
  const subjectType = (
    NotificationSubjectTypeValues as readonly string[]
  ).includes(row.subjectType)
    ? (row.subjectType as NotificationSubjectType)
    : "application";

  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    subjectType,
    subjectId: row.subjectId,
    actionRoute: row.actionRoute,
    // ON-SET Phase 8 — read straight off the row. The tier was decided when
    // the notification was written; re-deriving it here would let a later
    // change to the classifier rewrite what we did in the past.
    priority: row.priority,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
