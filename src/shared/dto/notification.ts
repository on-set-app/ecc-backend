import { z } from "zod";

import {
  NotificationPriorityValues,
  NotificationSubjectTypeValues,
  NotificationTypeValues,
} from "../enums";

// =============================================================================
// Notification DTOs — Sprint 5.
// -----------------------------------------------------------------------------
// In-app notification feed. Title/body are rendered server-side at write
// time using the recipient's locale (falls back to 'en'), so list reads
// are pure key-value lookups with no i18n round-trips.
//
// Push delivery via Expo is deferred to Sprint 6; this aggregate only
// covers persistence + listing + read tracking.
// =============================================================================

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

export const ListNotificationsQuery = z.object({
  // When `true`, returns only unread notifications. The mobile bell icon
  // calls this with `unread=true&limit=1` to populate the badge dot
  // without fetching the full list.
  unread: z.coerce.boolean().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListNotificationsQuery = z.infer<typeof ListNotificationsQuery>;

// ---------------------------------------------------------------------------
// Read views
// ---------------------------------------------------------------------------

export const NotificationView = z.object({
  id: z.string(),
  type: z.enum(NotificationTypeValues),
  title: z.string(),
  body: z.string(),
  subjectType: z.enum(NotificationSubjectTypeValues),
  subjectId: z.string(),
  /**
   * ON-SET Phase 8 — the tier this row was delivered at, decided at write
   * time. The feed styles by it (INSTANT rows read as results, SILENT as
   * ambient), and it is the only place a user can see that something arrived
   * without a push. Rows written before Phase 8 default to STANDARD.
   */
  priority: z.enum(NotificationPriorityValues),
  // Deep-link target. When null the mobile client falls back to the
  // canonical list (applications or bookings) for the subject type.
  actionRoute: z.string().nullable(),
  // ISO timestamp; null means the notification hasn't been read yet.
  // Mobile renders unread rows with the brand accent + dot.
  readAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type NotificationView = z.infer<typeof NotificationView>;

export const NotificationListResult = z.object({
  items: z.array(NotificationView),
  // Unread-count summary so the mobile bell badge reads from the same
  // round-trip as the list. When `unread=true` was passed, this still
  // reflects the user's TOTAL unread count, not the page size.
  unreadCount: z.number().int().min(0),
  nextCursor: z.string().nullable(),
});
export type NotificationListResult = z.infer<typeof NotificationListResult>;

// `GET /v1/notifications/unread-count` — micro-endpoint hit on app foreground
// to refresh the bell badge without paying for a full list read.
export const UnreadCountResult = z.object({
  // Every unread bell row, MESSAGE_RECEIVED included (unchanged meaning).
  unreadCount: z.number().int().min(0),
  /**
   * Round 4 C1 — the app-icon badge. The server owns this number; the app
   * passes it straight to `setBadgeCountAsync`, and every push carries the
   * same value in its top-level `badge`.
   *
   *   badge = unread bell rows whose type is NOT MESSAGE_RECEIVED
   *         + open threads with at least one unread USER message from the
   *           other person
   *
   * One event counts once. Chat counts by thread: each chat message also
   * writes a MESSAGE_RECEIVED bell row, so counting those rows would count
   * every message twice and one per message instead of one per
   * conversation. (Reading the thread, or marking all chats read, also
   * marks the reader's MESSAGE_RECEIVED rows for it read; a push carries
   * its bell row's id as `data.notificationId`.) Every other event counts
   * by its bell row: the SYSTEM lines that shortlist and booking events
   * also write in the thread never count (they stay unread in the Messages
   * tab, whose counts are separate). See BadgeRepository for the exact
   * rules.
   */
  badge: z.number().int().min(0),
});
export type UnreadCountResult = z.infer<typeof UnreadCountResult>;

// UX phase B8 (docs/ux-phase/B8-settings.md): the account's push switch.
// `GET /v1/me/notification-settings` and `PATCH` with the same shape. While
// pushEnabled is false no push of any kind (sound, silent, badge-only)
// reaches the account's devices; the bell list is unchanged and the device
// tokens stay registered, so switching back on works at once. Default true.
export const NotificationSettingsView = z.object({
  pushEnabled: z.boolean(),
});
export type NotificationSettingsView = z.infer<typeof NotificationSettingsView>;

export const UpdateNotificationSettingsInput = z.object({
  pushEnabled: z.boolean(),
});
export type UpdateNotificationSettingsInput = z.infer<
  typeof UpdateNotificationSettingsInput
>;
