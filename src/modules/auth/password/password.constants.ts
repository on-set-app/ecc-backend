// =============================================================================
// Round 4: password sign-in limits (AUTH-CONTRACT.md). Every window is the
// one hour of the other auth doors (RATE_LIMIT_WINDOW_SECONDS), in the same
// AuthRateLimit table, swept by the same hourly job, and answered with the
// same 429 OTP_TOO_MANY_ATTEMPTS { retryAfterSeconds }. Per-IP limits are
// generous: Egyptian mobile carriers put many people behind one address.
// =============================================================================

/** Failed logins per address per hour; then every login to it is refused. */
export const LOGIN_FAILURES_PER_EMAIL_PER_HOUR = 10;
/** Login attempts per client IP per hour. */
export const LOGIN_PER_IP_PER_HOUR = 60;
/** Password sign-ups per client IP per hour. */
export const SIGNUP_PER_IP_PER_HOUR = 30;
/** "Forgot password" requests per address per hour. */
export const FORGOT_PER_EMAIL_PER_HOUR = 5;
/** "Forgot password" requests per client IP per hour. */
export const FORGOT_PER_IP_PER_HOUR = 30;
/** Reset attempts (any outcome) per client IP per hour. */
export const RESET_PER_IP_PER_HOUR = 30;
/** Apple + Google sign-in attempts per client IP per hour. */
export const SOCIAL_PER_IP_PER_HOUR = 60;

/**
 * "Forgot password" answers this long after its rate limits, whatever the
 * address: the lookup, the code insert and the email (normally well under
 * a second) run meanwhile, so the answer's timing does not tell an address
 * with an account from one without. Sending that takes longer finishes
 * after the answer.
 */
export const FORGOT_ANSWER_AFTER_MS = 1_000;

/**
 * UX phase B1: a password reset with a code that fails (RESET_CODE_INVALID)
 * answers this long after its check starts, never sooner, whatever the
 * address (an account with or without a live code, an admin, none).
 */
export const RESET_CODE_REFUSAL_AFTER_MS = 500;

/**
 * A reset token row (a link emailed before UX phase B1 replaced links with
 * codes) is kept this long after it expires, so a late click still answers
 * RESET_TOKEN_EXPIRED (then RESET_TOKEN_INVALID once gone). The hourly auth
 * sweep deletes it after that.
 */
export const RESET_TOKEN_RETENTION_AFTER_EXPIRY_SECONDS = 24 * 3600;

/**
 * At most this many password hashes or verifications run at once per
 * instance. One scrypt at the shared cost (N=2^16, r=8) takes 64 MiB; the API
 * runs on 512 MiB Cloud Run instances, so the rest queue briefly.
 */
export const PASSWORD_HASH_CONCURRENCY = 2;
/**
 * At most this many callers wait for a scrypt slot per instance (about two
 * seconds of work at the shared cost); one more answers 503 AUTH_BUSY at
 * once instead of queueing without bound.
 */
export const PASSWORD_HASH_MAX_WAITING = 32;
/** A caller waits at most this long for a scrypt slot; then 503 AUTH_BUSY. */
export const PASSWORD_HASH_WAIT_TIMEOUT_MS = 5_000;
