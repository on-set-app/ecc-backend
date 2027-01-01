/** Wrong guesses allowed per code; the next one locks it (same as the Lua cap). */
export const MAX_CODE_ATTEMPTS = 5;

/** Fixed window for the login-code and email-status request limits. */
export const RATE_LIMIT_WINDOW_SECONDS = 3600;

// UX phase B1: wrong codes per address, whatever the code (login, password
// reset, email verification) and however many were sent: a new code restarts
// its own MAX_CODE_ATTEMPTS, never this (code-guess-budget.ts).
export const CODE_GUESS_FAILURES_PER_HOUR = 10;
export const CODE_GUESS_FAILURES_PER_DAY = 20;

/**
 * AuthRateLimit.key prefixes: `<scope>:<subject>`. The email-status check
 * (round 4 set 2) has its own buckets, so checking an address never spends
 * the code-request budget, and the other way round. The subject of an ip
 * scope is rateLimitIpKey(ip): the IPv4 address, or the IPv6 /64.
 */
export const RATE_LIMIT_SCOPES = {
  EMAIL: "otp:email",
  IP: "otp:ip",
  STATUS_EMAIL: "email-status:email",
  STATUS_IP: "email-status:ip",
  // Round 4: the password and Apple/Google doors (password.constants.ts has
  // the limits). LOGIN_EMAIL counts failed logins only (each attempt takes a
  // slot before its password check and gives it back unless it failed); the
  // rest count every request.
  LOGIN_EMAIL: "password-login:email",
  LOGIN_IP: "password-login:ip",
  SIGNUP_IP: "password-signup:ip",
  FORGOT_EMAIL: "password-forgot:email",
  FORGOT_IP: "password-forgot:ip",
  RESET_IP: "password-reset:ip",
  SOCIAL_IP: "social-signin:ip",
  // UX phase B1: email verification by code (account-code.constants.ts has
  // the limits). The send is counted per account, not per address.
  VERIFY_SEND_USER: "email-verify-send:user",
  VERIFY_SEND_IP: "email-verify-send:ip",
  VERIFY_CHECK_IP: "email-verify-check:ip",
  // The same sends per account over 24 hours (auth-rate-limit.ts
  // DAY_WINDOW_SCOPES), and the wrong-code budget per address over one hour
  // and over 24 hours (code-guess-budget.ts).
  VERIFY_SEND_USER_DAY: "email-verify-send:user-day",
  CODE_GUESS_HOUR: "code-guess:email",
  CODE_GUESS_DAY: "code-guess:email-day",
  // Update 5: confirming an account deletion. REAUTH_USER counts failed
  // confirmations only, as LOGIN_EMAIL does; the code sends are counted as
  // the verification sends are.
  REAUTH_USER: "account-delete-reauth:user",
  DELETE_SEND_USER: "account-delete-send:user",
  DELETE_SEND_IP: "account-delete-send:ip",
} as const satisfies Record<string, string>;
