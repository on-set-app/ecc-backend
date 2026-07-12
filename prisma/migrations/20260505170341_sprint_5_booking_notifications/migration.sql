/*
  Warnings:

  - You are about to drop the `Shortlist` table. If the table is not empty, all the data it contains will be lost.
  - Added the required column `agreedPayStatus` to the `Booking` table without a default value. This is not possible if the table is not empty.
  - Added the required column `applicationId` to the `Booking` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('APPLICATION_SHORTLISTED', 'APPLICATION_REJECTED', 'APPLICATION_WITHDRAWN', 'BOOKING_ISSUED', 'BOOKING_ACCEPTED', 'BOOKING_DECLINED', 'BOOKING_CANCELLED', 'BOOKING_COMPLETED');

-- AlterEnum
ALTER TYPE "BookingStatus" ADD VALUE 'CANCELLED';

-- DropForeignKey
ALTER TABLE "Shortlist" DROP CONSTRAINT "Shortlist_producerId_fkey";

-- DropForeignKey
ALTER TABLE "Shortlist" DROP CONSTRAINT "Shortlist_roleId_fkey";

-- DropForeignKey
ALTER TABLE "Shortlist" DROP CONSTRAINT "Shortlist_talentId_fkey";

-- DropIndex
DROP INDEX "Booking_producerId_status_idx";

-- DropIndex
DROP INDEX "Booking_talentId_status_idx";

-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "cancelledBookingCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "declinedBookingCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "agreedPayAmountEgp" INTEGER,
ADD COLUMN     "agreedPayStatus" "PayStatus" NOT NULL,
ADD COLUMN     "applicationId" TEXT NOT NULL,
ADD COLUMN     "cancellationReason" TEXT,
ADD COLUMN     "cancelledAt" TIMESTAMP(3),
ADD COLUMN     "declineReason" TEXT;

-- DropTable
DROP TABLE "Shortlist";

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "actionRoute" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Booking_talentId_status_issuedAt_idx" ON "Booking"("talentId", "status", "issuedAt");

-- CreateIndex
CREATE INDEX "Booking_producerId_status_issuedAt_idx" ON "Booking"("producerId", "status", "issuedAt");

-- CreateIndex
CREATE INDEX "Booking_roleId_status_idx" ON "Booking"("roleId", "status");

-- CreateIndex
CREATE INDEX "Booking_applicationId_idx" ON "Booking"("applicationId");

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
