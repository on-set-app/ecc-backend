-- UX phase B8 (4 of 4, see 20261221180000_ux_b8_settings): the offer's
-- reply-by day and usage terms, and the talent's attendance and shoot-done
-- stamps. Nullable, catalog-only; the previous revision never touches them.

SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "replyBy" DATE,
ADD COLUMN     "talentAttendanceConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "talentCompletedAt" TIMESTAMP(3),
ADD COLUMN     "usageTerms" TEXT;
