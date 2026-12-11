import { applyDeadlineDay } from "@shared";

import {
  ProjectApplyDeadlineAfterShootError,
  ProjectApplyDeadlinePastError,
  ProjectApplyDeadlineRequiredError,
} from "../../common/errors/domain-errors";

// =============================================================================
// Production round 4 (G) — required project dates: the apply-deadline rules.
// -----------------------------------------------------------------------------
// Every comparison is between Cairo calendar days (applyDeadlineDay), never
// instants: the app picks a day and encodes it at some time on that day.
//
//   REQUIRED     no deadline. At submit, at first publish, and when a live
//                project clears it.
//   PAST         the deadline day is before today. Today is allowed — the
//                auto-close sweep keeps a deadline open until its Cairo day
//                ends (shared/scheduling/apply-deadline.ts), so a deadline of
//                today is a real, if short, window.
//   AFTER_SHOOT  the deadline day is after the shoot-start day. The shoot
//                day itself is allowed. Skipped while there is no shoot start
//                (a draft); submit requires one first (SHOOT_DATES_REQUIRED).
//
// Both shoot modes have a fixed start (DAYS derives shootStart from its first
// day), so AFTER_SHOOT applies to both whenever a start exists.
// =============================================================================

export interface DeadlineDates {
  readonly applyDeadline: Date | null;
  readonly shootStart: Date | null;
}

const dayOf = (instant: Date | null | undefined): string | null =>
  instant ? applyDeadlineDay(instant) : null;

function assertNotPast(deadline: Date, now: Date): void {
  if (applyDeadlineDay(deadline) < applyDeadlineDay(now)) {
    throw new ProjectApplyDeadlinePastError(
      "The application deadline can't be before today (Cairo time)",
    );
  }
}

function assertNotAfterShoot(deadline: Date, shootStart: Date | null): void {
  if (shootStart && applyDeadlineDay(deadline) > applyDeadlineDay(shootStart)) {
    throw new ProjectApplyDeadlineAfterShootError(
      "The application deadline must be on or before the first shoot day",
    );
  }
}

/**
 * Submit (DRAFT → PENDING_REVIEW): the project becomes a promise to talent,
 * so the deadline must exist and hold — REQUIRED, then PAST, then
 * AFTER_SHOOT, the most actionable first.
 */
export function assertDeadlineForSubmit(dates: DeadlineDates, now: Date): void {
  if (!dates.applyDeadline) {
    throw new ProjectApplyDeadlineRequiredError(
      "Set an application deadline before submitting — talent need to know when applications close",
    );
  }
  assertNotPast(dates.applyDeadline, now);
  assertNotAfterShoot(dates.applyDeadline, dates.shootStart);
}

/**
 * First publish: the admin approval of a project that was never live
 * (`firstPublishedAt === null`). Owner decision: never publish a casting
 * call talent can't apply to. A deadline of today at submit is past once the
 * Cairo day ends, so the submit rules run again, unchanged — same codes, same
 * order. Only the words change: the moderator can't edit the project, so the
 * way out is a rejection the producer can act on. A re-approval (a live
 * project an edit sent back to review) never comes here, which keeps legacy
 * live projects with a past or missing deadline re-approvable.
 */
export function assertDeadlineForFirstPublish(
  dates: DeadlineDates,
  now: Date,
): void {
  try {
    assertDeadlineForSubmit(dates, now);
  } catch (err) {
    throw forModerator(err);
  }
}

/** The same error class (so the same code), worded for the moderator. */
function forModerator(err: unknown): unknown {
  if (err instanceof ProjectApplyDeadlineRequiredError) {
    return new ProjectApplyDeadlineRequiredError(
      "No application deadline",
      "The casting call has no application deadline — reject with a reason so the producer can set one",
    );
  }
  if (err instanceof ProjectApplyDeadlinePastError) {
    return new ProjectApplyDeadlinePastError(
      "The application deadline has passed",
      "The application deadline has passed — reject with a reason so the producer can pick a new date",
    );
  }
  if (err instanceof ProjectApplyDeadlineAfterShootError) {
    return new ProjectApplyDeadlineAfterShootError(
      "The application deadline is after the first shoot day",
      "The application deadline is after the first shoot day — reject with a reason so the producer can pick a new date",
    );
  }
  return err;
}

/**
 * Create, and reopen-applications: a draft may open without a deadline (the
 * wizard asks on a later step), but one that is sent obeys the day rules.
 */
export function assertDeadlineIfSet(dates: DeadlineDates, now: Date): void {
  if (!dates.applyDeadline) return;
  assertNotPast(dates.applyDeadline, now);
  assertNotAfterShoot(dates.applyDeadline, dates.shootStart);
}

/**
 * Update. Runs only when the deadline or the shoot start actually moves,
 * compared at Cairo-day granularity — the granularity of the rules
 * themselves. An edit that re-sends the stored dates (or the same days in
 * another encoding) checks nothing, so a live project whose legacy deadline
 * is past or missing still takes edits to everything else (decision 5).
 *
 * What a move checks:
 *   - the deadline moved: REQUIRED if it was cleared and `required` (a live
 *     project), PAST, and AFTER_SHOOT;
 *   - only the shoot start moved: AFTER_SHOOT. An unchanged deadline is not
 *     re-judged against the clock — moving the shoot of a call whose
 *     casting already closed must not demand a new future deadline — and a
 *     deadline-less legacy project is not made to add one to move its shoot.
 */
export function assertDeadlineChange(
  stored: DeadlineDates,
  next: DeadlineDates,
  opts: { readonly required: boolean },
  now: Date,
): void {
  const deadlineMoved =
    dayOf(stored.applyDeadline) !== dayOf(next.applyDeadline);
  const shootStartMoved = dayOf(stored.shootStart) !== dayOf(next.shootStart);
  if (!deadlineMoved && !shootStartMoved) return;
  if (!next.applyDeadline) {
    if (deadlineMoved && opts.required) {
      throw new ProjectApplyDeadlineRequiredError(
        "A live casting call needs an application deadline — move it instead of clearing it",
      );
    }
    return;
  }
  if (deadlineMoved) assertNotPast(next.applyDeadline, now);
  assertNotAfterShoot(next.applyDeadline, next.shootStart);
}
