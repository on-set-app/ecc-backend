// =============================================================================
// Schedule constants (ON-SET Phase 8) — mirrored to the mobile tree.
// -----------------------------------------------------------------------------
// Availability, conflict detection and the scheduled-notification family all
// key off the same handful of numbers. They live here rather than at their
// call sites because the client renders windows the server enforces: a
// horizon the calendar screen lets you scroll past but the API rejects is a
// bug the user experiences as the app losing their input.
// =============================================================================

/**
 * The timezone that defines what "a day" means on this platform.
 *
 * Shoot times are stored as UTC instants but happen in Egypt, and the talent
 * reads their calendar in local time. A shoot at 22:00 UTC on the 12th is the
 * 13th in Cairo — resolving days in UTC would put it on the wrong date on the
 * user's own screen roughly one shoot in twelve.
 *
 * It lives in the mirrored constants rather than beside the server's conflict
 * maths because the client also has to answer "which day is today" to render
 * a calendar, and the two answers must be the same one. A device set to
 * another timezone must still see the calendar the server enforces.
 */
export const PLATFORM_TIMEZONE = 'Africa/Cairo';

/**
 * How far ahead a talent may block days.
 *
 * A year is longer than any Egyptian production books ahead, and short enough
 * that the calendar query stays a bounded range scan rather than an unbounded
 * table read.
 */
export const UNAVAILABLE_DAY_HORIZON_DAYS = 365;

/**
 * How many days one block/unblock request may carry.
 *
 * The calendar screen blocks a range by tapping two ends, so a request is
 * naturally a handful of days; 60 covers "I'm away for two months" without
 * letting a single request write a year of rows.
 */
export const UNAVAILABLE_DAYS_MAX_PER_REQUEST = 60;

/**
 * The widest window the calendar may read in one request. Twelve months of
 * days is ~366 rows — one index scan, no pagination needed.
 */
export const UNAVAILABLE_DAYS_MAX_RANGE_DAYS = 366;

/**
 * Wire format for a calendar day: `YYYY-MM-DD`, never an ISO instant.
 *
 * `TalentUnavailableDay.date` is `@db.Date` — a day, not a moment. Sending it
 * as a datetime would re-open the trap that cost a Phase 7 smoke run: the dev
 * DB session runs Africa/Cairo (+03) against `TIMESTAMP WITHOUT TIME ZONE`,
 * so an instant crosses a day boundary depending on who serializes it. A
 * calendar day has no timezone and must not acquire one on the wire.
 */
export const CALENDAR_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Length of a `YYYY-MM-DD` string — used to slice an ISO instant safely. */
export const CALENDAR_DAY_LENGTH = 10;

/**
 * How many pending invitations the hub carries inline. Beyond this the tile
 * counter is the truth and the user taps through; the hub is a summary, not
 * a list surface.
 */
export const HUB_INVITATION_LIMIT = 5;

/**
 * Lead time on the shoot reminder. Two days is late enough to still be
 * actionable (arrange transport, clear the day) and early enough that the
 * user has not already left.
 */
export const SHOOT_REMINDER_LEAD_DAYS = 2;

/**
 * How long after a booking completes the rating nudge fires. A day lets the
 * shoot settle without the experience going stale.
 */
export const RATING_REMINDER_DELAY_HOURS = 24;

/**
 * How long the rating nudge stays eligible. Past this a review is archaeology
 * and the nudge is noise, so the sweep stops offering it.
 */
export const RATING_REMINDER_WINDOW_DAYS = 14;
