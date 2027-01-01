-- Update 5: account deletion with a one-week hold, then erasure.
--
-- Only new nullable columns (no default, no backfill) and one new enum
-- value: existing rows are not rewritten and keep reading as they do today
-- (nothing held, nothing erased).
--
--   User.erasedAt            set by the erase job on the anonymised row
--   Application.heldAt       an open application on hold for its talent
--   Booking.heldAt           an ISSUED offer on hold for either party
--   Project.heldAt / heldFromStatus, Role.heldAt
--                            a producer's live call closed for the hold,
--                            and what a restore puts back
--   TalentProfile.heldFromVisibility
--                            the visibility a restore puts back (the hold
--                            forces HIDDEN)
--   Thread.heldAt / heldFromStatus
--                            a conversation closed for the hold, and the
--                            status a restore puts back
--   AccountCodePurpose.ACCOUNT_DELETION
--                            the code that confirms deletion for an
--                            email-code-only account

-- AlterEnum
ALTER TYPE "AccountCodePurpose" ADD VALUE 'ACCOUNT_DELETION';

-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "heldAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "heldAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "heldAt" TIMESTAMP(3),
ADD COLUMN     "heldFromStatus" "ProjectStatus";

-- AlterTable
ALTER TABLE "Role" ADD COLUMN     "heldAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN     "heldFromVisibility" "ProfileVisibility";

-- AlterTable
ALTER TABLE "Thread" ADD COLUMN     "heldAt" TIMESTAMP(3),
ADD COLUMN     "heldFromStatus" "ConversationStatus";

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "erasedAt" TIMESTAMP(3);
