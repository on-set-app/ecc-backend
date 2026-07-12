-- Add Message.bookingId reference for offer cards in threads
-- NULL for USER messages and non-booking SYSTEM messages.
-- SetNull on delete so purging a booking leaves the narration paper-trail intact.

ALTER TABLE "Message" ADD COLUMN "bookingId" TEXT;

ALTER TABLE "Message" ADD CONSTRAINT "Message_booking_fk" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE SET NULL;
