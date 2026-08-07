// =============================================================================
// Notification delivery constants (ON-SET Phase 8) — mirrored to mobile.
// -----------------------------------------------------------------------------
// The backend addresses an Android channel by id in the Expo push payload;
// the mobile client creates the channel with that id at registration. Neither
// side can verify the other at compile time, so the ids live here and both
// import them. A typo would not throw — it would silently deliver every push
// through Android's fallback channel.
// =============================================================================

import type { NotificationPriority } from '../enums';

/**
 * Android notification channel ids, **versioned from day one**.
 *
 * Android channels are immutable once created: importance, sound and light
 * colour are fixed at creation on every device that has already installed the
 * app. `createNotificationChannelAsync` on an existing id is a silent no-op,
 * which means a channel cannot be "fixed" — it can only be replaced by a new
 * id, and the replacement is invisible in testing because a fresh install
 * gets the new definition either way.
 *
 * The `.v1` suffix is therefore not decoration. When a tier's behaviour has
 * to change, bump to `.v2`: existing installs pick up a genuinely new channel
 * instead of quietly keeping the old one forever.
 *
 * The app already ships a channel id `'default'` carrying the retired Phase-1
 * gold accent. It is deliberately left alone rather than "corrected" — see
 * LEGACY_ANDROID_CHANNEL_ID.
 */
export const ANDROID_CHANNEL_IDS = {
  INSTANT: 'onset.instant.v1',
  STANDARD: 'onset.standard.v1',
  SILENT: 'onset.silent.v1',
} as const satisfies Record<NotificationPriority, string>;

export type AndroidChannelId =
  (typeof ANDROID_CHANNEL_IDS)[keyof typeof ANDROID_CHANNEL_IDS];

/**
 * The channel every shipped install already has.
 *
 * Editing it is a no-op on exactly the devices that have it, so an "improved"
 * definition would apply only to fresh installs — a divergence no amount of
 * testing on a new device would reveal. It is left as-is and simply no longer
 * addressed by new sends.
 */
export const LEGACY_ANDROID_CHANNEL_ID = 'default';

/**
 * iOS sound per tier. `null` means the push is delivered without a sound.
 * SILENT never reaches this map — it sends no push at all.
 */
export const IOS_NOTIFICATION_SOUNDS = {
  INSTANT: 'default',
  STANDARD: 'default',
  SILENT: null,
} as const satisfies Record<NotificationPriority, string | null>;

/** Batch ceiling shared by every scheduled-notification sweep. */
export const SCHEDULED_NOTIFICATION_BATCH_LIMIT = 500;
