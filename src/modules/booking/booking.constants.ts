// =============================================================================
// Booking constants — named values for cross-file references.
// =============================================================================

/**
 * How many whole Cairo days after the shoot ends (the end of its last day —
 * see shared/scheduling/shoot-end.ts) an ACCEPTED booking auto-flips
 * to COMPLETED. Window is generous on purpose: gives talent time to
 * dispute the wrap and producer time to cancel; ECC has no payment leg
 * so there's no money escrow to time against.
 */
export const BOOKING_AUTO_COMPLETE_GRACE_DAYS = 7;

/**
 * Cron schedule for the auto-complete sweep. 3 AM Cairo time daily —
 * after most shoots wrap, before any morning notification windows.
 * Format is standard 5-field cron (minute hour day month weekday).
 */
export const BOOKING_AUTO_COMPLETE_CRON = "0 3 * * *";
