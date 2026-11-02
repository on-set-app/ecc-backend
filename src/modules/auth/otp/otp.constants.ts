/** Wrong guesses allowed per code; the next one locks it (same as the Lua cap). */
export const MAX_CODE_ATTEMPTS = 5;

/** Fixed window for the login-code request limits. */
export const RATE_LIMIT_WINDOW_SECONDS = 3600;

/** AuthRateLimit.key prefixes: `<scope>:<subject>`. */
export const RATE_LIMIT_SCOPES = {
  EMAIL: "otp:email",
  IP: "otp:ip",
} as const satisfies Record<string, string>;
