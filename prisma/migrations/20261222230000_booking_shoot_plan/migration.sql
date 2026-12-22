-- Bookings and messages phase: the shoot plan the producer shares once the
-- talent has accepted. Two nullable columns; no existing row changes.
ALTER TABLE "Booking" ADD COLUMN "callTime" TIMESTAMP(3),
ADD COLUMN "prepNotes" TEXT;
