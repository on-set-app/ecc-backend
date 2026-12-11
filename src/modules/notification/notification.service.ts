import { Injectable, Logger } from "@nestjs/common";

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
} from "../../infra/cache/cache-keys";
import { CacheService } from "../../infra/cache/cache.service";
import { BadgeRepository } from "../push/badge.repository";

import {
  NotificationRepository,
  type CreateNotificationData,
} from "./notification.repository";

import {
  coerceLocale,
  renderNotification,
  toRenderTokens,
  type SupportedLocale,
} from "./notification.templates";

import type { Notification } from "@prisma/client";

// =============================================================================
// NotificationService — orchestrates the user-facing notification feed.
// -----------------------------------------------------------------------------
// Three responsibilities:
//   1. List + read tracking for the user (called from REST endpoints)
//   2. Persist new notifications (called from NotificationListener which
//      subscribes to domain events)
//   3. Bulk read-tracking + unread count for the bell badge, plus the
//      app-icon badge (round 4 C1, defined in BadgeRepository)
//
// The listener calls `record()` which does NO authorization — by the time
// an event fires, the upstream module already validated the actor. The
// REST surface (`list`, `markAsRead`, `markAllAsRead`) does enforce
// ownership via NotificationRepository.findByIdForUser.
// =============================================================================

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    private readonly repo: NotificationRepository,
    private readonly cache: CacheService,
    private readonly badges: BadgeRepository,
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
    const locale = await this.readerLocale(userId);
    const items = (hasMore ? rows.slice(0, query.limit) : rows).map((row) =>
      toNotificationView(row, locale),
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

  /**
   * `unreadCount` is every unread bell row (unchanged). `badge` is the
   * app-icon number: unread bell rows except MESSAGE_RECEIVED, plus open
   * threads with an unread USER message from the other person, so one event
   * counts once — see BadgeRepository for why chat counts by thread and why
   * SYSTEM lines never count. Pushes carry the same number, counted at send
   * time.
   *
   * The badge never costs the endpoint its old field: round-3 builds read
   * only `unreadCount`, so a failed badge count is logged and answered with
   * the bell count instead (see badgeOrNull).
   */
  async unreadCount(userId: string): Promise<UnreadCountResult> {
    // Started together; the badge promise settles to null on failure, so it
    // can never reject unobserved even if the bell count throws.
    const badge = this.badgeOrNull(userId);
    const unreadCount = await this.cachedUnreadCount(userId);
    return { unreadCount, badge: (await badge) ?? unreadCount };
  }

  async markAsRead(userId: string, id: string): Promise<NotificationView> {
    // Ownership check first — never act on someone else's row.
    const existing = await this.repo.findByIdForUser(id, userId);
    if (!existing) throw new NotFoundError("Notification not found");
    const locale = await this.readerLocale(userId);
    if (existing.readAt !== null) {
      // Already read → return existing (idempotent). Mobile clients can
      // hit this on stale cache flush without provoking a 4xx.
      return toNotificationView(existing, locale);
    }
    const updated = await this.repo.markAsRead(id);
    if (!updated) {
      // Race: another request flipped it just now. Return current state.
      const refetched = await this.repo.findByIdForUser(id, userId);
      if (!refetched) throw new NotFoundError("Notification not found");
      return toNotificationView(refetched, locale);
    }
    await this.invalidateCounts(userId);
    return toNotificationView(updated, locale);
  }

  async markAllAsRead(userId: string): Promise<{ updatedCount: number }> {
    const updatedCount = await this.repo.markAllAsRead(userId);
    await this.invalidateCounts(userId);
    return { updatedCount };
  }

  // ===========================================================================
  // Internal write path (called by NotificationListener)
  // ===========================================================================

  async record(data: CreateNotificationData): Promise<NotificationView> {
    const created = await this.repo.create(data);
    await this.invalidateCounts(data.userId);
    return toNotificationView(created, null);
  }

  private async readerLocale(userId: string): Promise<SupportedLocale> {
    return coerceLocale(await this.repo.findUserLocale(userId));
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

  /**
   * Same cache-aside as the bell count. Bell writes drop it below; the
   * thread half is dropped by MessagingService on mark-read, on a new chat
   * message and when a thread opens or closes. SYSTEM lines never count, so
   * appending one leaves it alone (its event's bell row drops it here).
   */
  private cachedBadge(userId: string): Promise<number> {
    return this.cache.getOrSet(
      cacheKeys.appBadge(userId),
      UNREAD_CACHE_TTL_SECONDS,
      () => this.badges.countForUser(userId),
    );
  }

  /**
   * The badge, or null when it could not be counted. The caller then uses
   * the bell count, which keeps `badge` a number (the contract) without
   * an extra query on a database that just failed one. It is the safe side
   * of wrong: it is exactly the bell the user sees, it never shows 0 while
   * unread bell rows exist (a 0 would clear the icon), and the next
   * successful fetch or push corrects it. Nothing is cached on failure.
   */
  private async badgeOrNull(userId: string): Promise<number | null> {
    try {
      return await this.cachedBadge(userId);
    } catch (err) {
      this.logger.warn(
        `Badge count failed for user ${userId}; answering with the bell count: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  /** Every bell write changes both the bell count and the app-icon badge. */
  private invalidateCounts(userId: string): Promise<void> {
    return this.cache.invalidate(
      cacheKeys.notificationUnread(userId),
      cacheKeys.appBadge(userId),
    );
  }
}

// ---------------------------------------------------------------------------
// Mapper kept inline because Notification rows have no joined relations.
// ---------------------------------------------------------------------------

/**
 * `locale` null means "as stored" (the write path, which just rendered it).
 * Otherwise a row carrying params is re-rendered in that locale, so a user
 * who switches language reads their whole feed in the new one. Rows written
 * before params existed keep their stored strings.
 */
function renderedText(
  row: Notification,
  locale: SupportedLocale | null,
): { title: string; body: string } {
  const tokens = locale ? toRenderTokens(row.params) : null;
  if (!locale || !tokens) return { title: row.title, body: row.body };
  return renderNotification(row.type, locale, tokens);
}

function toNotificationView(
  row: Notification,
  locale: SupportedLocale | null,
): NotificationView {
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
    ...renderedText(row, locale),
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
