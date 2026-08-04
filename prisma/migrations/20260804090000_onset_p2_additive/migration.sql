-- CreateEnum
CREATE TYPE "ConversationStatus" AS ENUM ('PENDING', 'CONFIRMED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('ADULT_TALENT', 'KID_TALENT', 'AGENT_CLIENT');

-- CreateEnum
CREATE TYPE "ShotType" AS ENUM ('HEADSHOT', 'FULL_BODY', 'PROFILE', 'THREE_QUARTER', 'DIGITALS', 'OTHER');

-- CreateEnum
CREATE TYPE "TravelReadiness" AS ENUM ('OWN_GOVERNORATE', 'ALL_EGYPT', 'INTERNATIONAL');

-- CreateEnum
CREATE TYPE "ClothingSize" AS ENUM ('XS', 'S', 'M', 'L', 'XL', 'XXL');

-- CreateEnum
CREATE TYPE "HairColor" AS ENUM ('BLACK', 'BROWN', 'BLONDE', 'RED', 'GREY');

-- CreateEnum
CREATE TYPE "HairTexture" AS ENUM ('STRAIGHT', 'WAVY', 'CURLY', 'COARSE');

-- CreateEnum
CREATE TYPE "HairLength" AS ENUM ('SHORT', 'MEDIUM', 'LONG');

-- CreateEnum
CREATE TYPE "EyeColor" AS ENUM ('BROWN', 'HAZEL', 'GREEN', 'BLUE', 'GREY');

-- CreateEnum
CREATE TYPE "Eyewear" AS ENUM ('GLASSES', 'LENSES', 'NONE');

-- CreateEnum
CREATE TYPE "BloodType" AS ENUM ('A_POS', 'A_NEG', 'B_POS', 'B_NEG', 'AB_POS', 'AB_NEG', 'O_POS', 'O_NEG');

-- CreateEnum
CREATE TYPE "MaritalStatus" AS ENUM ('SINGLE', 'MARRIED', 'DIVORCED');

-- CreateEnum
CREATE TYPE "EducationLevel" AS ENUM ('STUDENT', 'DIPLOMA', 'BACHELORS', 'POSTGRADUATE');

-- CreateEnum
CREATE TYPE "RoleAgeGroup" AS ENUM ('ADULT', 'KID');

-- CreateEnum
CREATE TYPE "ConsentDoc" AS ENUM ('TERMS', 'PRIVACY');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "TalentCategory" ADD VALUE 'CONTENT_CREATOR';
ALTER TYPE "TalentCategory" ADD VALUE 'COMMERCIAL_TALENT';

-- DropForeignKey
ALTER TABLE "Message" DROP CONSTRAINT "Message_booking_fk";

-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN     "capturedAt" TIMESTAMP(3),
ADD COLUMN     "shotType" "ShotType";

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "applyDeadline" TIMESTAMP(3),
ADD COLUMN     "coverUrl" TEXT;

-- AlterTable
ALTER TABLE "Role" ADD COLUMN     "ageGroup" "RoleAgeGroup",
ADD COLUMN     "categories" "TalentCategory"[] DEFAULT ARRAY[]::"TalentCategory"[],
ADD COLUMN     "skillRequirements" JSONB;

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN     "allergies" TEXT,
ADD COLUMN     "bloodType" "BloodType",
ADD COLUMN     "clothingSize" "ClothingSize",
ADD COLUMN     "educationLevel" "EducationLevel",
ADD COLUMN     "eyeColor" "EyeColor",
ADD COLUMN     "eyewear" "Eyewear",
ADD COLUMN     "fears" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "hairColor" "HairColor",
ADD COLUMN     "hairLength" "HairLength",
ADD COLUMN     "hairTexture" "HairTexture",
ADD COLUMN     "hasBraces" BOOLEAN,
ADD COLUMN     "hasPassport" BOOLEAN,
ADD COLUMN     "hasTattoo" BOOLEAN,
ADD COLUMN     "isUnionMember" BOOLEAN,
ADD COLUMN     "lookChanges" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "maritalStatus" "MaritalStatus",
ADD COLUMN     "scars" TEXT,
ADD COLUMN     "shoeSizeEu" INTEGER,
ADD COLUMN     "slug" TEXT,
ADD COLUMN     "stageName" TEXT,
ADD COLUMN     "tattooLocation" TEXT,
ADD COLUMN     "travelReadiness" "TravelReadiness",
ADD COLUMN     "weightKg" INTEGER;

-- AlterTable
ALTER TABLE "TapeRequest" ADD COLUMN     "slateSnapshot" JSONB,
ADD COLUMN     "tapeLimitSec" INTEGER,
ADD COLUMN     "watchedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Thread" ADD COLUMN     "conversationStatus" "ConversationStatus" NOT NULL DEFAULT 'PENDING';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "accountType" "AccountType",
ADD COLUMN     "fullName" TEXT,
ALTER COLUMN "locale" SET DEFAULT 'ar';

-- CreateTable
CREATE TABLE "UserConsent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "doc" "ConsentDoc" NOT NULL,
    "version" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserConsent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavedRole" (
    "id" TEXT NOT NULL,
    "talentId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TalentUnavailableDay" (
    "id" TEXT NOT NULL,
    "talentId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TalentUnavailableDay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalCredit" (
    "id" TEXT NOT NULL,
    "talentId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT,
    "year" INTEGER,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExternalCredit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UserConsent_userId_doc_acceptedAt_idx" ON "UserConsent"("userId", "doc", "acceptedAt");

-- CreateIndex
CREATE INDEX "SavedRole_roleId_idx" ON "SavedRole"("roleId");

-- CreateIndex
CREATE UNIQUE INDEX "SavedRole_talentId_roleId_key" ON "SavedRole"("talentId", "roleId");

-- CreateIndex
CREATE UNIQUE INDEX "TalentUnavailableDay_talentId_date_key" ON "TalentUnavailableDay"("talentId", "date");

-- CreateIndex
CREATE INDEX "ExternalCredit_talentId_idx" ON "ExternalCredit"("talentId");

-- CreateIndex
CREATE INDEX "Role_categories_idx" ON "Role" USING GIN ("categories");

-- CreateIndex
CREATE UNIQUE INDEX "TalentProfile_slug_key" ON "TalentProfile"("slug");

-- CreateIndex
CREATE INDEX "Thread_talentId_conversationStatus_lastMessageAt_idx" ON "Thread"("talentId", "conversationStatus", "lastMessageAt");

-- CreateIndex
CREATE INDEX "Thread_producerId_conversationStatus_lastMessageAt_idx" ON "Thread"("producerId", "conversationStatus", "lastMessageAt");

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserConsent" ADD CONSTRAINT "UserConsent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedRole" ADD CONSTRAINT "SavedRole_talentId_fkey" FOREIGN KEY ("talentId") REFERENCES "TalentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedRole" ADD CONSTRAINT "SavedRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TalentUnavailableDay" ADD CONSTRAINT "TalentUnavailableDay_talentId_fkey" FOREIGN KEY ("talentId") REFERENCES "TalentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalCredit" ADD CONSTRAINT "ExternalCredit_talentId_fkey" FOREIGN KEY ("talentId") REFERENCES "TalentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
