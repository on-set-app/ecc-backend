/** Wrong guesses allowed per code; the next one locks it (same as the Lua cap). */
export const MAX_CODE_ATTEMPTS = 5;

/** Fixed window for the login-code and email-status request limits. */
export const RATE_LIMIT_WINDOW_SECONDS = 3600;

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
} as const satisfies Record<string, string>;
