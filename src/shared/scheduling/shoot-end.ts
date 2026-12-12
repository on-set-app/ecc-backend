import {
  platformDayStartUtc,
  shiftPlatformDay,
  toPlatformDay,
  type DayWindow,
} from "./platform-day";

// =============================================================================
// When a shoot is over — the ONE rule every "has the shoot ended" reader uses
// (auto-close sweep, apply gate, discovery feed, booking completion gate and
// auto-complete sweep). BACKEND ONLY, like the rest of this folder.
// -----------------------------------------------------------------------------
// `shootEnd` is the LAST shoot day, stored as an instant somewhere on that day
// (DAYS projects derive it as `${day}T00:00:00.000Z`, which is 02:00/03:00 in
// Cairo; RANGE clients send the same encoding). Comparing that instant to
// `now` ended a shoot at the START of its last day. A shoot ends when its last
// day ends in platform time: at the first instant of the next Cairo day.
//
// Both modes share the rule because a DAYS project's shootEnd is derived from
// its last listed day on write.
// =============================================================================

/**
 * The SQL bound: a shoot whose last day is stored at `shootEnd` has been over
 * for at least `graceDays` whole days iff `shootEnd < shootEndCutoff(now, graceDays)`.
 *
 * It is the start of the Cairo day `graceDays` before today — "the last day
 * is before today" without casting the column, so Project(shootEnd) stays
 * indexable.
 */
export function shootEndCutoff(now: Date, graceDays = 0): Date {
  return platformDayStartUtc(shiftPlatformDay(toPlatformDay(now), -graceDays));
}

/** Is the shoot whose last day is stored at `shootEnd` over at `now`? */
export function hasShootEnded(shootEnd: Date, now: Date = new Date()): boolean {
  return shootEnd.getTime() < shootEndCutoff(now).getTime();
}

/** The instant the shoot ends: the start of the Cairo day after its last day. */
export function shootEndsAt(shootEnd: Date): Date {
  return platformDayStartUtc(shiftPlatformDay(toPlatformDay(shootEnd), 1));
}

/**
 * The next shoot day on or after `today` (both `YYYY-MM-DD`, platform time),
 * or null when the shoot is over or has no dates.
 *
 * RANGE: the start while it is ahead, today while it is under way. DAYS: the
 * first listed day that is today or later — a gap day is not a shoot day.
 */
export function nextShootDay(
  window: DayWindow | null,
  today: string,
): string | null {
  if (!window) return null;
  if (window.days) return window.days.find((day) => day >= today) ?? null;
  if (window.end < today) return null;
  return window.start >= today ? window.start : today;
}
