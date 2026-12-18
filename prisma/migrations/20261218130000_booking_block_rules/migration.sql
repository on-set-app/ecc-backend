-- =============================================================================
-- Round 4 simplification 02 — blocking after a booking.
--   * BookingCancelReason and Booking.cancelReasonCode: who or what cancelled
--     a CANCELLED booking. PRODUCER (their cancel, or a reject / un-shortlist
--     that cancelled the offer), TALENT (a withdrawal that cancelled the
--     offer), BLOCKED (the talent blocked the producer before the shoot
--     ended), SYSTEM (an account closure, the minor-roles cleanup). Every
--     cancel writes it from now on. BookingView reads it as
--     `cancelledByViewer`, and as `cancelReasonCode` BLOCKED for the talent.
--   * notification type PRODUCER_BOOKING_CANCELLED: the producer's neutral
--     notice for each booking a block cancelled.
--   * TalentProducerBlock.cancelledBookings: the admin block row's count of
--     bookings the block cancelled (see the end of this file).
-- DDL generated with `prisma migrate diff`.
--
-- Thread.closedByBlock is not stored (it is derived from the block list at
-- read time), so there is nothing to backfill for threads.
-- =============================================================================

-- CreateEnum
CREATE TYPE "BookingCancelReason" AS ENUM ('PRODUCER', 'TALENT', 'BLOCKED', 'SYSTEM');

-- AlterEnum (the new value is not used inside this migration)
ALTER TYPE "NotificationType" ADD VALUE 'PRODUCER_BOOKING_CANCELLED';

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "cancelReasonCode" "BookingCancelReason";

-- -----------------------------------------------------------------------------
-- Backfill: existing CANCELLED rows, as far as the data can tell.
--
-- Before this migration a cancel recorded no actor, and a block never
-- cancelled a booking, so no existing row is BLOCKED. Only rows that can be
-- shown to come from the producer's cancel route (POST bookings/:id/cancel)
-- are marked, as PRODUCER. That route is the only writer of
-- `cancellationReason`; the only path that has ever cancelled an ACCEPTED
-- booking (account closure and the minor-roles cleanup flag an accepted
-- booking for an admin instead, and a withdraw, reject or un-shortlist only
-- cancels an ISSUED offer); and the only writer of
-- Application.cancelledBookingCount, once per booking it cancels.
--
-- Every other old CANCELLED row (an offer cancelled by a withdrawal, a
-- reject, an un-shortlist, an account closure or the cleanup, or by the
-- producer without a reason on an application that also lost an offer some
-- other way) stays NULL: unknown, which reads `cancelledByViewer` false for
-- both sides, the neutral "This booking was cancelled."
-- -----------------------------------------------------------------------------

-- 1. A free-text reason, or a cancel after the talent accepted.
UPDATE "Booking"
SET "cancelReasonCode" = 'PRODUCER'
WHERE "status" = 'CANCELLED'
  AND "cancelReasonCode" IS NULL
  AND ("cancellationReason" IS NOT NULL OR "acceptedAt" IS NOT NULL);

-- 2. The cancelled offers of an application whose cancelledBookingCount
--    equals its number of CANCELLED bookings: every one of them came through
--    the producer's cancel route. Assumes the counter was never bumped twice
--    for one booking (if it had been, an application that also lost an offer
--    another way could match, and that offer would be marked PRODUCER). The
--    route has been status-guarded since 2026-11-02, the release that also
--    made withdraw, reject and un-shortlist cancel offers.
UPDATE "Booking" AS b
SET "cancelReasonCode" = 'PRODUCER'
FROM "Application" AS a
WHERE b."applicationId" = a."id"
  AND b."status" = 'CANCELLED'
  AND b."cancelReasonCode" IS NULL
  AND a."cancelledBookingCount" > 0
  AND a."cancelledBookingCount" = (
    SELECT COUNT(*)
    FROM "Booking" AS c
    WHERE c."applicationId" = a."id"
      AND c."status" = 'CANCELLED'
  );

-- -----------------------------------------------------------------------------
-- The admin block row (GET /v1/admin/talent-blocks) gains cancelledBookings:
-- the ACCEPTED bookings the block cancelled, totalled like the other cascade
-- counts (block-outcome.ts). A row that already has counts starts at 0, which
-- is exact: before this migration a block never cancelled a booking. A row
-- from before the counts were kept stays all null. The CHECK is rewritten to
-- cover the fifth count.
-- -----------------------------------------------------------------------------

-- AlterTable
ALTER TABLE "TalentProducerBlock" ADD COLUMN     "cancelledBookings" INTEGER;

UPDATE "TalentProducerBlock"
SET "cancelledBookings" = 0
WHERE "withdrawnApplications" IS NOT NULL
  AND "cancelledBookings" IS NULL;

ALTER TABLE "TalentProducerBlock" DROP CONSTRAINT IF EXISTS "TalentProducerBlock_cascade_counts";
ALTER TABLE "TalentProducerBlock" ADD CONSTRAINT "TalentProducerBlock_cascade_counts" CHECK (
  num_nulls("withdrawnApplications", "declinedBookings", "declinedInvitations", "closedThreads", "cancelledBookings") = 5
  OR (
    num_nulls("withdrawnApplications", "declinedBookings", "declinedInvitations", "closedThreads", "cancelledBookings") = 0
    AND LEAST("withdrawnApplications", "declinedBookings", "declinedInvitations", "closedThreads", "cancelledBookings") >= 0
  )
);
