// =============================================================================
// Trust & verification policy (ON-SET Phase 6).
// -----------------------------------------------------------------------------
// Every number a producer or talent can read off a trust surface is defined
// here, so that "what does 3/4 mean" has exactly one answer in the codebase.
// =============================================================================

/**
 * Slots on the trust ladder: phone, profile completeness, guardian consent,
 * government ID.
 *
 * Deliberately equal to TAPE_SLATE_LADDER_MAX. The slate card printed above
 * a self-tape and the badge on a profile must never disagree about how many
 * slots exist — a talent reading "3/4" in one place and "3/5" in another has
 * no way to tell which surface is lying.
 */
export const TRUST_LADDER_MAX = 4;

/**
 * Minimum number of paid-on-time attestations before the aggregate is shown
 * at all.
 *
 * Two independent reasons, both blocking:
 *  - Statistical: one or two answers is noise, not a payment record.
 *  - Re-identification: below this, a single talent's answer is visible as a
 *    100%/0% swing, and the producer can work out who said it. The whole
 *    point of the attestation is that answering it is safe.
 */
export const TRUST_PAID_ATTESTATION_MIN_SAMPLE = 3;

/**
 * Storage prefix for identity documents. NOT under `talent/` — these are not
 * media assets, they are never public, and they belong to a user rather than
 * to a talent profile (producers file them too).
 */
export const VERIFICATION_DOC_KEY_PREFIX = "private/identity";

/** A phone photo of an ID or a licence PDF. Generous, but not a video. */
export const VERIFICATION_DOC_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Lifetime of a reviewer's signed read URL. Same 15 minutes as tape
 * streaming: long enough to look at the document, short enough that a URL
 * pasted into a ticket is dead by the time anyone else opens it.
 */
export const VERIFICATION_DOC_TTL_SECONDS = 900;

/** e.g. a Film Syndicate licence number. Free-text — formats vary by issuer. */
export const VERIFICATION_REFERENCE_MAX_LENGTH = 64;

// =============================================================================
// Producer business verification (round 4 set 2).
// -----------------------------------------------------------------------------
// An approval lasts PRODUCER_VERIFICATION_VALID_MONTHS from the moment the
// last required document was approved. Inside the renewal window a producer
// may re-file documents that are still approved; reminders go out at each of
// PRODUCER_VERIFICATION_REMINDER_DAYS before the end.
// =============================================================================

/** How long a producer approval lasts (owner decision 2026-12-12). */
export const PRODUCER_VERIFICATION_VALID_MONTHS = 12;

/** Days before expiry from which approved documents may be re-filed. */
export const PRODUCER_VERIFICATION_RENEWAL_WINDOW_DAYS = 30;

/**
 * How recent an approved document must be to count toward a grant or a
 * renewal (and toward keeping the badge across an entityType change): its
 * decision was made within this many days. An older approval no longer
 * counts and the document can be filed again.
 */
export const PRODUCER_VERIFICATION_SET_WINDOW_DAYS = 90;

/** "Approval expires soon" reminders, in days before expiry, largest first. */
export const PRODUCER_VERIFICATION_REMINDER_DAYS = [30, 7] as const;

/**
 * An Egyptian tax registration number (رقم التسجيل الضريبي): nine digits,
 * usually printed as 123-456-789. Stored as the nine digits.
 */
export const EGYPT_TAX_ID_DIGITS = 9;
