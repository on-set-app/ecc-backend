-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'PROJECT_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE 'PROJECT_REJECTED';
ALTER TYPE "NotificationType" ADD VALUE 'MODERATION_WARNING';
ALTER TYPE "NotificationType" ADD VALUE 'CONTENT_HIDDEN';
ALTER TYPE "NotificationType" ADD VALUE 'CONTENT_RESTORED';
ALTER TYPE "NotificationType" ADD VALUE 'REPORT_RESOLVED';

-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "systemParams" JSONB;

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "params" JSONB;
