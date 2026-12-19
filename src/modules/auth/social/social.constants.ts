// =============================================================================
// Apple and Google ID-token verification (round 4, AUTH-CONTRACT.md).
// -----------------------------------------------------------------------------
// The issuers and key-set URLs are the providers' published constants; the
// audiences come from APPLE_CLIENT_IDS / GOOGLE_CLIENT_IDS.
// =============================================================================

export const APPLE_ISSUER = "https://appleid.apple.com";
export const APPLE_JWKS_URL = "https://appleid.apple.com/auth/keys";

/** Google signs ID tokens with either spelling of its issuer. */
export const GOOGLE_ISSUERS = [
  "https://accounts.google.com",
  "accounts.google.com",
] as const;
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
/**
 * The one domain whose mailboxes Google owns: there, `email_verified` is
 * authoritative without a Workspace `hd` (social-token-verifier.ts).
 */
export const GOOGLE_CONSUMER_DOMAIN = "gmail.com";

/** Both providers sign ID tokens with RS256; nothing else is accepted. */
export const SOCIAL_TOKEN_ALGORITHMS = ["RS256"] as const;

/** Allowed clock difference on exp / iat. */
export const SOCIAL_TOKEN_CLOCK_TOLERANCE_SECONDS = 60;

/**
 * Longest a token may have lived since `iat`. Google ID tokens live an hour
 * and Apple identity tokens ten minutes, so `exp` is the real bound; this
 * also refuses an `iat` in the future.
 */
export const SOCIAL_TOKEN_MAX_AGE_SECONDS = 3600;

/** Apple's "Hide My Email" relay domain. */
export const APPLE_PRIVATE_RELAY_DOMAIN = "privaterelay.appleid.com";

/** A cached key set is refetched after this long, to follow key rotation. */
export const JWKS_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * A token whose `kid` is not in the cached set refetches the set once, but
 * not if it was fetched less than this long ago: a flood of made-up kids
 * costs at most one fetch per provider per minute.
 */
export const JWKS_UNKNOWN_KID_COOLDOWN_MS = 60 * 1000;

/** Timeout of one key-set fetch. */
export const JWKS_FETCH_TIMEOUT_MS = 5_000;

/**
 * After a key-set fetch fails, that set is not fetched again for this long:
 * during a provider outage sign-ins answer at once (from the cached set, or
 * 503 AUTH_PROVIDER_UNAVAILABLE) instead of each waiting out the timeout.
 */
export const JWKS_FAILURE_BACKOFF_MS = 60 * 1000;
