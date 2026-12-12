// =============================================================================
// Booking lifecycle constants (ON-SET Phase 9) — mirrored to the mobile tree.
// -----------------------------------------------------------------------------
// Which booking states count as "still real" is a question several surfaces
// ask and used to answer in different ways: the producer's project-close
// guard and the dashboard tiles among them. A set that drifts between them
// shows up as a project that cannot close while its dashboard says nothing
// is booked.
// =============================================================================

import { BookingStatuses, type BookingStatus } from "../enums";

/**
 * A booking that still binds both sides.
 *
 * ISSUED is an outstanding offer the talent may still accept; ACCEPTED is a
 * day they have cleared. Closing a project over either one would cancel work
 * someone is counting on, so close is refused while any of these exist rather
 * than cascading through them.
 *
 * DECLINED / CANCELLED are dead. COMPLETED is history — it cannot bind a
 * future day, and a project whose bookings all completed is exactly the
 * project a producer is trying to mark finished.
 */
export const LIVE_BOOKING_STATUSES: readonly BookingStatus[] = [
  BookingStatuses.ISSUED,
  BookingStatuses.ACCEPTED,
] as const;

/**
 * How many blocking bookings a close-refusal names before it stops counting
 * up. The error tells the producer what to deal with; past a handful the list
 * stops being a to-do list and the total is the useful number.
 */
export const CLOSE_BLOCKERS_NAMED_MAX = 5;
