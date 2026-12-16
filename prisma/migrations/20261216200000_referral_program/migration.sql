-- =============================================================================
-- Talent referral program (docs/referral/CONTRACT.md). Additive only.
--   * ReferralCode (PERSONAL one per owner via the unique ownerUserId;
--     CAMPAIGN with ownerUserId NULL), unique normalised code
--   * ReferralRedemption, one per user ever (unique userId)
--   * AppSetting key/value store for the admin-editable sign-up switch
--     (no row = defaults: talentReferralRequired false, referralsPaused false)
--   * User.referredByUserId / User.referralCodeId
--   * TalentProfile.foundingTalentAt (exposed as foundingTalent)
--   * notification type REFERRAL_SEAT_EARNED
-- Generated with `prisma migrate diff`, then hand-tuned for a live table:
-- a lock timeout, so a busy "User" fails the deploy fast instead of queueing
-- every query behind it, and the "User" foreign keys added NOT VALID then
-- validated, so the full-table check takes no exclusive lock.
-- =============================================================================

SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "ReferralCodeKind" AS ENUM ('PERSONAL', 'CAMPAIGN');

-- CreateEnum
CREATE TYPE "ReferralCodeStatus" AS ENUM ('ACTIVE', 'PAUSED', 'REVOKED');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'REFERRAL_SEAT_EARNED';

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN     "foundingTalentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "referralCodeId" TEXT,
ADD COLUMN     "referredByUserId" TEXT;

-- CreateTable
CREATE TABLE "ReferralCode" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "ReferralCodeKind" NOT NULL,
    "status" "ReferralCodeStatus" NOT NULL DEFAULT 'ACTIVE',
    "ownerUserId" TEXT,
    "label" TEXT,
    "partnerName" TEXT,
    "maxUses" INTEGER NOT NULL,
    "usesCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3),
    "ownerDeviceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReferralCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralRedemption" (
    "id" TEXT NOT NULL,
    "codeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "inviterUserId" TEXT,
    "deviceId" TEXT,
    "flagged" BOOLEAN NOT NULL DEFAULT false,
    "qualifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferralRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReferralCode_code_key" ON "ReferralCode"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralCode_ownerUserId_key" ON "ReferralCode"("ownerUserId");

-- CreateIndex
CREATE INDEX "ReferralCode_kind_status_createdAt_idx" ON "ReferralCode"("kind", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralRedemption_userId_key" ON "ReferralRedemption"("userId");

-- CreateIndex
CREATE INDEX "ReferralRedemption_codeId_createdAt_idx" ON "ReferralRedemption"("codeId", "createdAt");

-- CreateIndex
CREATE INDEX "ReferralRedemption_inviterUserId_createdAt_idx" ON "ReferralRedemption"("inviterUserId", "createdAt");

-- CreateIndex
CREATE INDEX "ReferralRedemption_deviceId_idx" ON "ReferralRedemption"("deviceId");

-- CreateIndex
CREATE INDEX "User_referredByUserId_idx" ON "User"("referredByUserId");

-- CreateIndex
CREATE INDEX "User_referralCodeId_idx" ON "User"("referralCodeId");

-- AddForeignKey (NOT VALID, then VALIDATE: no long lock on "User")
ALTER TABLE "User" ADD CONSTRAINT "User_referredByUserId_fkey" FOREIGN KEY ("referredByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "User" VALIDATE CONSTRAINT "User_referredByUserId_fkey";

-- AddForeignKey (NOT VALID, then VALIDATE: no long lock on "User")
ALTER TABLE "User" ADD CONSTRAINT "User_referralCodeId_fkey" FOREIGN KEY ("referralCodeId") REFERENCES "ReferralCode"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "User" VALIDATE CONSTRAINT "User_referralCodeId_fkey";

-- AddForeignKey
ALTER TABLE "ReferralCode" ADD CONSTRAINT "ReferralCode_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralRedemption" ADD CONSTRAINT "ReferralRedemption_codeId_fkey" FOREIGN KEY ("codeId") REFERENCES "ReferralCode"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralRedemption" ADD CONSTRAINT "ReferralRedemption_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

