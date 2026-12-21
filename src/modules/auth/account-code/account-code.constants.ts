// =============================================================================
// UX phase B1: 6-digit codes emailed to an existing account (password reset,
// email verification). Attempts per code are MAX_CODE_ATTEMPTS and the resend
// cooldown is OTP_RESEND_COOLDOWN_SECONDS, as for the login code. The request
// limits share the AuthRateLimit table, window and 429 of the other doors.
// =============================================================================

/** A code works for this long, once. */
export const ACCOUNT_CODE_TTL_MINUTES = 15;

/** Verification codes sent per account per hour. */
export const VERIFY_SEND_PER_USER_PER_HOUR = 5;
/** Verification codes sent per account per 24 hours. */
export const VERIFY_SEND_PER_USER_PER_DAY = 10;
/** Verification codes sent per client IP per hour. */
export const VERIFY_SEND_PER_IP_PER_HOUR = 30;
/** Verification checks (any outcome) per client IP per hour. */
export const VERIFY_CHECK_PER_IP_PER_HOUR = 30;
