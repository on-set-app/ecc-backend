-- QA 2026-11-02 (moderation slice): STUB of the lifecycle slice's
-- BookingAttention table (their migration 20261102113408_booking_attention),
-- so the admin "Bookings needing attention" queue builds and is tested
-- before the merge. Idempotent; DROP THIS MIGRATION at merge in favour of
-- lifecycle's.
DO $$ BEGIN
  CREATE TYPE "BookingAttentionReason" AS ENUM ('ACCOUNT_DELETED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "BookingAttention" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "reason" "BookingAttentionReason" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,

    CONSTRAINT "BookingAttention_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "BookingAttention_resolvedAt_createdAt_idx"
  ON "BookingAttention"("resolvedAt", "createdAt");
CREATE INDEX IF NOT EXISTS "BookingAttention_bookingId_idx"
  ON "BookingAttention"("bookingId");

DO $$ BEGIN
  ALTER TABLE "BookingAttention" ADD CONSTRAINT "BookingAttention_bookingId_fkey"
    FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
