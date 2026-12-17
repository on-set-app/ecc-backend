// =============================================================================
// Backend-only referral numbers (the shared ones are in
// src/shared/constants/referral.ts).
// =============================================================================

/**
 * At most this many INVALID code lookups per hour (contract §3, §4):
 * GET /v1/referrals/:code per IP and per X-Device-Id, and POST /v1/auth/role
 * (switch on) per user and per IP. A valid result is never counted; once a
 * bucket is full every lookup from it answers 429 until the hour is over.
 */
export const REFERRAL_CHECK_INVALID_PER_HOUR = 10;

/** AuthRateLimit key prefixes (`<scope>:<subject>`), swept hourly. */
export const REFERRAL_RATE_LIMIT_SCOPES = {
  CHECK_IP: "referral-check:ip",
  CHECK_DEVICE: "referral-check:device",
  ROLE_USER: "referral-role:user",
  ROLE_IP: "referral-role:ip",
} as const;

/** Tries at a fresh random code before giving up on a unique collision. */
export const REFERRAL_CODE_CREATE_ATTEMPTS = 5;

/** Longest normalised code we look up (a stored code is ≤ 24). */
export const REFERRAL_CODE_LOOKUP_MAX_LENGTH = 40;

/**
 * GET /v1/me/referrals keeps the last this-many install ids (X-Device-Id)
 * the owner sent on their personal code; a redemption from one of them is
 * flagged as a self-referral (contract §4).
 */
export const REFERRAL_OWNER_DEVICE_IDS_MAX = 10;
