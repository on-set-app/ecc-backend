-- Update 5: the restore window goes from 7 to 30 days, with a release at
-- day 7.
--
-- One new nullable column (no default, no backfill): existing rows are not
-- rewritten. The window itself is not stored anywhere (it is computed from
-- User.deletedAt), so accounts already on hold get the 30-day window as soon
-- as the code ships.
--
--   User.holdReleasedAt  set by the day-7 release (in the hourly
--                        verification-retention job, whatever
--                        ACCOUNT_ERASURE_ENABLED says) when it cancels the
--                        ISSUED offers and withdraws the open applications
--                        this deletion put on hold. A restore after it is
--                        partial and clears it.

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "holdReleasedAt" TIMESTAMP(3);
