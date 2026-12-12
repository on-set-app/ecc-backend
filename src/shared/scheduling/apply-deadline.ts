import { platformDayStartUtc, toPlatformDay } from "./platform-day";

// =============================================================================
// When an apply deadline has passed — the ONE rule every reader uses (the
// auto-close sweep, the open-role predicate, the apply gate, reopen-role, the
// hub and the saved-call reminder), and the day the write-side checks compare
// (production round 4, G). BACKEND ONLY, like the rest of this folder.
// -----------------------------------------------------------------------------
// The app picks a calendar DAY for the deadline and sends it as an instant on
// that day — the DateField encoding `${day}T00:00:00.000Z` is 02:00/03:00 in
// Cairo. Comparing that instant to `now` closed applications at the START of
// the deadline day: the same bug shoot-end.ts fixed for shootEnd, and one
// that would close a "deadline today" call the hour it was published.
//
// So the deadline is a Cairo calendar day. Applications stay open through the
// whole day and close at the first instant of the next Cairo day, whatever
// time of day the client encoded the date at.
// =============================================================================

/** The Cairo calendar day (`YYYY-MM-DD`) a stored deadline falls on. */
export function applyDeadlineDay(deadline: Date): string {
  return toPlatformDay(deadline);
}

/**
 * The SQL bound: the deadline stored at `applyDeadline` has passed iff
 * `applyDeadline < applyDeadlineCutoff(now)` — the start of today in Cairo.
 *
 * "The deadline day is before today" without casting the column, so
 * Project(applyDeadline) stays indexable. A window "closes within N" is
 * `[cutoff(now), cutoff(now + N))`.
 */
export function applyDeadlineCutoff(now: Date): Date {
  return platformDayStartUtc(toPlatformDay(now));
}

/** Has the deadline stored at `deadline` passed at `now`? */
export function hasApplyDeadlinePassed(
  deadline: Date,
  now: Date = new Date(),
): boolean {
  return deadline.getTime() < applyDeadlineCutoff(now).getTime();
}
