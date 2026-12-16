// =============================================================================
// Talent referral program — numbers and names (docs/referral/CONTRACT.md).
// Mirrored by hand in ecc-mobile and ecc-admin; this file is the source.
// =============================================================================

/** Personal codes: 8 symbols from this alphabet (no 0/O/1/I/L). */
export const REFERRAL_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const REFERRAL_PERSONAL_CODE_LENGTH = 8;

/** Campaign codes: 4–24 characters of [A-Z0-9-], before normalisation. */
export const REFERRAL_CAMPAIGN_CODE_MIN_LENGTH = 4;
export const REFERRAL_CAMPAIGN_CODE_MAX_LENGTH = 24;

/** Shown in front of a code (`ONSET-7KQ4M2XA`); dropped by the normaliser. */
export const REFERRAL_CODE_DISPLAY_PREFIX = "ONSET";

/** Invite links: `https://on-set.app/i/<normalised code>`. */
export const REFERRAL_LINK_BASE = "https://on-set.app/i/";

/** Raw input caps on the wire (POST /auth/role). */
export const REFERRAL_CODE_INPUT_MAX_LENGTH = 40;
export const REFERRAL_DEVICE_ID_MAX_LENGTH = 128;

/** A personal code starts with this many seats… */
export const REFERRAL_PERSONAL_SEATS_DEFAULT = 5;
/** …earns +1 per qualified invitee while maxUses is below this cap… */
export const REFERRAL_PERSONAL_SEATS_CAP = 20;
/** …and makes its owner a Founding Talent at this many qualified invitees. */
export const REFERRAL_FOUNDING_THRESHOLD = 3;

/** GET /v1/me/referrals lists at most this many invitees, newest first. */
export const REFERRAL_INVITEES_MAX = 100;

/** Admin limits (contract §7). */
export const REFERRAL_ADMIN_MAX_USES_MIN = 1;
export const REFERRAL_ADMIN_MAX_USES_MAX = 100_000;
export const REFERRAL_ADMIN_SEAT_GRANT_MIN = 1;
export const REFERRAL_ADMIN_SEAT_GRANT_MAX = 50;
export const REFERRAL_ADMIN_PAGE_SIZE = 50;
export const REFERRAL_ADMIN_MAX_PAGE_SIZE = 100;
export const REFERRAL_ADMIN_LABEL_MAX_LENGTH = 120;
export const REFERRAL_ADMIN_REVOKE_REASON_MAX_LENGTH = 500;
export const REFERRAL_PAUSED_MESSAGE_MAX_LENGTH = 300;
/** POST …/codes/:id/revoke suspends at most this many joiners per call. */
export const REFERRAL_ADMIN_REVOKE_SUSPEND_MAX = 500;

/** GET /v1/public/signup-config may be cached this long. */
export const SIGNUP_CONFIG_CACHE_SECONDS = 60;

/** Mobile route a REFERRAL_SEAT_EARNED notification opens (Invite friends). */
export const REFERRAL_INVITE_FRIENDS_ROUTE = "/invite-friends";

/**
 * The app's random install id, sent on GET /v1/referrals/:code (its rate
 * limit) and GET /v1/me/referrals (self-referral detection); the same value
 * goes in POST /auth/role as `deviceId`.
 */
export const DEVICE_ID_HEADER = "X-Device-Id";

/** Keys of the AppSetting table. */
export const APP_SETTING_KEYS = {
  REFERRALS: "referrals",
} as const;

/** Why a code is not usable (GET /v1/referrals/:code, REFERRAL_CODE_INVALID). */
export const ReferralInvalidReasonValues = [
  "NOT_FOUND",
  "USED_UP",
  "EXPIRED",
  "REVOKED",
  "PAUSED",
] as const;
export type ReferralInvalidReason =
  (typeof ReferralInvalidReasonValues)[number];

export const ReferralCodeKindValues = ["PERSONAL", "CAMPAIGN"] as const;
export type ReferralCodeKind = (typeof ReferralCodeKindValues)[number];

export const ReferralCodeStatusValues = [
  "ACTIVE",
  "PAUSED",
  "REVOKED",
] as const;
export type ReferralCodeStatus = (typeof ReferralCodeStatusValues)[number];

/** An invitee's progress as GET /v1/me/referrals shows it. */
export const ReferralInviteeStatusValues = [
  "JOINED",
  "PROFILE_DONE",
  "VERIFIED",
] as const;
export type ReferralInviteeStatus =
  (typeof ReferralInviteeStatusValues)[number];
