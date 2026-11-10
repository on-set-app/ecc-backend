// =============================================================================
// Client links (ON-SET 2, R-18/R-19) — limits, lifetimes and wire names.
// -----------------------------------------------------------------------------
// Product limits shared with the app (expiry choices, caps, field lengths)
// live in @shared (src/shared/dto/client-link.ts). This file holds the
// server-only ones: the public page's abuse limits, PIN lock, media TTL.
// =============================================================================

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** The public page's path prefix (version-neutral, outside /v1). */
export const CLIENT_LINK_PUBLIC_PATH = "p";

// --- Signing (Decision 1) ---------------------------------------------------
/**
 * HKDF info for the link key. The key is HKDF-SHA256(JWT_ACCESS_SECRET, no
 * salt, this info, 32 bytes), so rotating JWT_ACCESS_SECRET invalidates every
 * client link ever shared (and every PIN cookie). Bump the version to rotate
 * links alone.
 */
export const CLIENT_LINK_HKDF_INFO = "onset/client-link/v1";
export const CLIENT_LINK_KEY_BYTES = 32;
/** The signature is the first 16 bytes of the HMAC: 22 base64url chars. */
export const CLIENT_LINK_SIG_BYTES = 16;
export const CLIENT_LINK_SIG_CONTEXT = "client-link";
export const CLIENT_LINK_PIN_COOKIE_CONTEXT = "client-link-pin";

// --- PIN (Decision 4) ---------------------------------------------------------
export const CLIENT_LINK_PIN_DIGITS = 4;
/** Wrong tries before the link locks. */
export const CLIENT_LINK_PIN_MAX_ATTEMPTS = 5;
export const CLIENT_LINK_PIN_LOCK_MS = HOUR_MS;
/** `cl_<linkId>`, scoped to /p/. */
export const CLIENT_LINK_PIN_COOKIE_PREFIX = "cl_";
export const CLIENT_LINK_PIN_COOKIE_PATH = "/p/";

// --- Abuse limits (Decision 7), per IP + link through the app's throttler ----
export const CLIENT_LINK_PAGE_LIMIT = 60;
export const CLIENT_LINK_PAGE_TTL_MS = MINUTE_MS;
/** PIN posts per IP + link; the 5-try lock is the real limit. */
export const CLIENT_LINK_PIN_POST_LIMIT = 20;
export const CLIENT_LINK_PIN_POST_TTL_MS = MINUTE_MS;
/**
 * Every /p request per IP, any link or none: the looser outer bucket that
 * also catches someone cycling through made-up tokens.
 */
export const CLIENT_LINK_IP_LIMIT = 240;
export const CLIENT_LINK_IP_TTL_MS = MINUTE_MS;
/** Throttler bucket name for the per-IP limit (the app's storage). */
export const CLIENT_LINK_IP_BUCKET = "client-link-ip";
export const CLIENT_LINK_PICKS_LIMIT = 10;
export const CLIENT_LINK_PICKS_TTL_MS = HOUR_MS;
/**
 * Submissions per link per hour, counted in the database so it holds across
 * instances and IPs (the throttler is per instance and per IP).
 */
export const CLIENT_LINK_SUBMISSIONS_PER_HOUR = 10;
export const CLIENT_LINK_SUBMISSION_WINDOW_MS = HOUR_MS;
/** Submissions one link takes over its whole life; then the page says so. */
export const CLIENT_LINK_MAX_SUBMISSIONS = 50;
/**
 * At most one CLIENT_PICKS_RECEIVED per link in this window. A client who
 * resends three times in a minute is one push, not three; the producer still
 * reads the latest picks on the link.
 */
export const CLIENT_LINK_PICKS_NOTIFY_GAP_MS = 10 * MINUTE_MS;
/** A reload inside this window is not another view. */
export const CLIENT_LINK_VIEW_DEDUP_MS = 30_000;
/**
 * Request bodies under /p. 30 entries × a 500-character Arabic comment,
 * percent-encoded (6 bytes a character), plus field names, fits in 128 KiB.
 */
export const CLIENT_LINK_MAX_BODY_BYTES = 128 * 1024;

// --- What the page shows (Decision 5) ----------------------------------------
/** Presigned GET lifetime for photos and tapes on the page. */
export const CLIENT_LINK_MEDIA_TTL_SECONDS = 1800;
export const CLIENT_LINK_PHOTOS_PER_ENTRY = 6;
export const CLIENT_LINK_TAPES_PER_ENTRY = 3;
/** The owner's newest notes per person, when includeNotes. */
export const CLIENT_LINK_NOTES_PER_ENTRY = 3;

/** Display timezone for dates rendered before the page script localises them. */
export const CLIENT_LINK_FALLBACK_TIMEZONE = "Africa/Cairo";
