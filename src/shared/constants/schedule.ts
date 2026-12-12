// =============================================================================
// Schedule constants (ON-SET Phase 8) — mirrored to the mobile tree.
// -----------------------------------------------------------------------------
// The hub and the scheduled-notification family key off the same handful of
// numbers. They live here rather than at their call sites because the client
// renders windows the server enforces.
//
// Round 4 set 2 removed the Calendar, and with it the blocked-day limits
// (UNAVAILABLE_*) and the calendar-day wire format (CALENDAR_DAY_*).
// =============================================================================

/**
 * The timezone that defines what "a day" means on this platform.
 *
 * Shoot times are stored as UTC instants but happen in Egypt, and the talent
 * reads their dates in local time. A shoot at 22:00 UTC on the 12th is the
 * 13th in Cairo — resolving days in UTC would put it on the wrong date on the
 * user's own screen roughly one shoot in twelve.
 *
 * It lives in the mirrored constants because the client also has to answer
 * "which day is today" (shoot dates, apply deadlines), and the two answers
 * must be the same one. A device set to another timezone must still see the
 * days the server enforces.
 */
export const PLATFORM_TIMEZONE = "Africa/Cairo";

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
