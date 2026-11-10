import type { SavedSearchFrequency } from "@shared";

// =============================================================================
// Saved-search alert sweeps (ON-SET 2, T-05) — schedules and bounds.
// -----------------------------------------------------------------------------
// The schedules are the public contract with Cloud Scheduler: keep them in
// step with `cron_jobs` in infra/modules/gcp/scheduler.tf (UTC).
// =============================================================================

/** Instant alerts: every 15 minutes. "As soon as a role is posted", honestly. */
export const SAVED_SEARCH_INSTANT_CRON = "*/15 * * * *";

/** Daily summary: 07:00 UTC, which is 09:00 in Cairo (the pilot's "9 AM"). */
export const SAVED_SEARCH_DAILY_CRON = "0 7 * * *";

/** The frequencies a sweep runs for. OFF is never swept. */
export type SweptFrequency = Exclude<SavedSearchFrequency, "OFF">;

/** Due searches read per batch: one count query each. */
export const SAVED_SEARCH_SWEEP_BATCH_SIZE = 200;

/**
 * Batches per sweep, so one pass is bounded (here 5 000 searches) and the
 * lock is never held open-endedly. Whatever is left is due on the next tick,
 * and the sweep says so in its log.
 */
export const SAVED_SEARCH_SWEEP_MAX_BATCHES = 25;

/**
 * A search is due only when its cursor is at least this old. It is what makes
 * a Cloud Scheduler retry (60–300 s after a failure) or a manual re-run a
 * no-op for every search the first run already handled: a daily summary
 * stays once a day, an instant alert stays once a tick.
 */
export const SAVED_SEARCH_MIN_ALERT_GAP_MS: Readonly<
  Record<SweptFrequency, number>
> = {
  INSTANT: 10 * 60_000,
  DAILY: 20 * 60 * 60_000,
};

/**
 * The sweep's cutoff sits this far behind "now". A role's createdAt (and a
 * project's firstPublishedAt) is stamped before its transaction commits; a
 * sweep reading in between would advance the cursor past a role it could
 * not see yet, and that role would never be alerted. A minute covers any
 * realistic commit lag; the role is simply picked up one tick later.
 */
export const SAVED_SEARCH_CUTOFF_LAG_MS = 60_000;
