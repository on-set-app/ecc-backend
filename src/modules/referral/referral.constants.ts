// =============================================================================
// Backend-only referral numbers (the shared ones are in
// src/shared/constants/referral.ts).
// =============================================================================

/**
 * GET /v1/referrals/:code: at most this many INVALID results per hour per IP
 * and per X-Device-Id (contract §3). A valid result is never counted; once a
 * bucket is full every check from it answers 429 until the hour is over.
 */
export const REFERRAL_CHECK_INVALID_PER_HOUR = 10;

/** AuthRateLimit key prefixes (`<scope>:<subject>`), swept hourly. */
export const REFERRAL_RATE_LIMIT_SCOPES = {
  CHECK_IP: "referral-check:ip",
  CHECK_DEVICE: "referral-check:device",
} as const;

/** Tries at a fresh random code before giving up on a unique collision. */
export const REFERRAL_CODE_CREATE_ATTEMPTS = 5;

/** Longest normalised code we look up (a stored code is ≤ 24). */
export const REFERRAL_CODE_LOOKUP_MAX_LENGTH = 40;
