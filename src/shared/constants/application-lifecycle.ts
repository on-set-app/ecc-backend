// =============================================================================
// Application lifecycle constants (ON-SET Phase 9) — mirrored to mobile.
// -----------------------------------------------------------------------------
// "Which applications are still live" is asked by the talent's calendar, the
// producer's dashboard counts and the applicant folders. Phase 8 answered it
// with a private Set inside the mobile schedule code; this is that set,
// promoted to the shared tree before a second copy could drift from it.
// =============================================================================

import { ApplicationStatuses, type ApplicationStatus } from '../enums';

/**
 * An application that is still in play.
 *
 * SUBMITTED is waiting on the producer; SHORTLISTED is waiting on a booking.
 * Both are outstanding for the talent and both belong in a producer's
 * "still to deal with" counts.
 *
 * BOOKED has moved on to the booking state machine and is counted there.
 * REJECTED and WITHDRAWN are over. Note there is no VIEWED status — a Phase 8
 * smoke run lost a probe to that phantom, and it is not in the enum.
 */
export const LIVE_APPLICATION_STATUSES: readonly ApplicationStatus[] = [
  ApplicationStatuses.SUBMITTED,
  ApplicationStatuses.SHORTLISTED,
] as const;
