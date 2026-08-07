import { z } from 'zod';

import {
  CALENDAR_DAY_PATTERN,
  UNAVAILABLE_DAYS_MAX_PER_REQUEST,
} from '../constants/schedule';
import { ConflictCheckValues, ConflictKindValues } from '../enums';

// =============================================================================
// Availability + conflict DTOs — ON-SET Phase 8.
// -----------------------------------------------------------------------------
// Two related contracts:
//   1. the days a talent has marked themselves unavailable, and
//   2. what a candidate shoot window collides with.
//
// They share a file because they share a definition of "a day". Splitting
// them is how the calendar and the conflict checker end up disagreeing about
// whether the 14th is blocked.
// =============================================================================

// ---------------------------------------------------------------------------
// A calendar day
// ---------------------------------------------------------------------------

/**
 * `YYYY-MM-DD`. A day, deliberately not an instant.
 *
 * The regex is checked first so an obviously malformed string fails cheaply;
 * the refine then rejects the values a regex cannot catch (`2026-02-31`,
 * `2026-13-01`) by round-tripping through UTC and requiring the same string
 * back. `Date.UTC` is used rather than `new Date(s)` so the host timezone
 * plays no part — the whole point of this type is that it has none.
 */
export const CalendarDay = z
  .string()
  .trim()
  .regex(CALENDAR_DAY_PATTERN, 'must be a YYYY-MM-DD date')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number);
    const parsed = new Date(Date.UTC(y, m - 1, d));
    return (
      parsed.getUTCFullYear() === y &&
      parsed.getUTCMonth() === m - 1 &&
      parsed.getUTCDate() === d
    );
  }, 'must be a real calendar date');
export type CalendarDay = z.infer<typeof CalendarDay>;

// ---------------------------------------------------------------------------
// Unavailable days
// ---------------------------------------------------------------------------

/**
 * `GET /v1/talents/me/unavailable-days?from=&to=` — inclusive on both ends.
 *
 * Both bounds are required. An open-ended read would be an unbounded scan
 * that grows with the account's age, for a screen that only ever renders one
 * month at a time.
 */
export const ListUnavailableDaysQuery = z.object({
  from: CalendarDay,
  to: CalendarDay,
});
export type ListUnavailableDaysQuery = z.infer<typeof ListUnavailableDaysQuery>;

/**
 * `PUT /v1/talents/me/unavailable-days` — block days.
 * `DELETE /v1/talents/me/unavailable-days` — unblock them.
 *
 * Both take the same body and both are idempotent: blocking an already-blocked
 * day and unblocking a free one are successes, not conflicts. The user's
 * intent ("the 14th is blocked") is already satisfied, and an error on the
 * second tap would be a lie about the state of their calendar.
 *
 * PUT is additive — it does NOT replace the set. A replace semantics here
 * would mean a client rendering September could silently wipe October.
 */
export const MutateUnavailableDaysInput = z.object({
  days: z.array(CalendarDay).min(1).max(UNAVAILABLE_DAYS_MAX_PER_REQUEST),
});
export type MutateUnavailableDaysInput = z.infer<
  typeof MutateUnavailableDaysInput
>;

export const UnavailableDaysResult = z.object({
  /** Blocked days inside the requested range, ascending. */
  days: z.array(CalendarDay),
});
export type UnavailableDaysResult = z.infer<typeof UnavailableDaysResult>;

// ---------------------------------------------------------------------------
// Conflicts
// ---------------------------------------------------------------------------

/**
 * One thing a candidate window collides with.
 *
 * `start`/`end` are the COLLIDING item's own window, not the intersection —
 * the dialog says "clashes with Ramadan Ad, 12–14 Sep", which needs the other
 * commitment's dates, not the overlap's. A single-day item has start === end.
 *
 * They are CalendarDays, not instants, because conflict detection is
 * day-granular: two shoots on the same day clash whether or not their hours
 * overlap — a person cannot be in two places, and we do not collect call
 * times. Emitting instants would invite a client to compare hours and
 * conclude, wrongly, that 09:00–13:00 and 18:00–22:00 are compatible.
 */
export const ConflictItem = z.object({
  kind: z.enum(ConflictKindValues),
  /** Populated for BOOKING; null for a self-blocked day, which has no project. */
  bookingId: z.string().nullable(),
  projectId: z.string().nullable(),
  projectTitle: z.string().nullable(),
  start: CalendarDay,
  end: CalendarDay,
});
export type ConflictItem = z.infer<typeof ConflictItem>;

/**
 * The result of checking a candidate window against a talent's commitments.
 *
 * **This is advisory. Nothing in the system blocks on it.** A talent who
 * wants to apply to two overlapping shoots may have a reason we cannot see —
 * a half-day call, a role that films evenings, an arrangement with both
 * producers. The platform's job is to make sure they know, not to decide.
 *
 * `status` is three-valued on purpose; see ConflictCheckValues. `items` is
 * empty unless `status === 'CONFLICT'`.
 */
export const ConflictInfo = z.object({
  status: z.enum(ConflictCheckValues),
  items: z.array(ConflictItem),
});
export type ConflictInfo = z.infer<typeof ConflictInfo>;
