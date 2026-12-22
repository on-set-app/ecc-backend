-- Design profile fields (docs/ux-phase/B9-design-profile-fields.md): the
-- talent profile fields the new design shows that the API lacked.
--
-- What changes (additive only: no stored value is rewritten, and builds in
-- use never read or write these):
--   1. Ten new value types.
--   2. TalentProfile gains nationality (ISO 3166-1 alpha-2), facialHair,
--      remoteWork, workSchedule, an experience level per profile tab,
--      specializations, actingGenres, rolePreferences, modelingPreferences,
--      onCameraSpeaking, preferredIndustries and contentTypes. Null or the
--      empty list on every existing row: "not said".
--   3. ExternalCredit gains projectTypeKey (the credit's format) and billing.
--
-- The new columns are nullable or have constant defaults: since Postgres 11
-- that is a catalog change, with no table rewrite. The lock timeout makes a
-- busy table fail the deploy fast instead of queueing every query behind it.
--
-- Hand-written part (Prisma does not model CHECK constraints, so
-- schema.prisma only carries a comment and this is not drift): the
-- nationality format CHECK.

SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "FacialHair" AS ENUM ('NONE', 'STUBBLE', 'SHORT_BEARD', 'FULL_BEARD', 'MOUSTACHE', 'GOATEE');

-- CreateEnum
CREATE TYPE "WorkSchedule" AS ENUM ('FLEXIBLE', 'WEEKDAYS', 'WEEKENDS', 'EVENINGS');

-- CreateEnum
CREATE TYPE "ExperienceLevel" AS ENUM ('BEGINNER', 'INTERMEDIATE', 'ADVANCED');

-- CreateEnum
CREATE TYPE "TalentSpecialization" AS ENUM ('FILM_TV', 'THEATRE', 'COMEDY', 'COMMERCIAL_ACTING', 'PRODUCT_DEMO', 'TESTIMONIAL', 'PRESENTING');

-- CreateEnum
CREATE TYPE "ActingGenre" AS ENUM ('DRAMA', 'COMEDY', 'THRILLER', 'ACTION', 'ROMANCE', 'HORROR', 'HISTORICAL', 'FAMILY');

-- CreateEnum
CREATE TYPE "RolePreference" AS ENUM ('LEAD', 'SUPPORTING', 'SPEAKING', 'NON_SPEAKING', 'BACKGROUND');

-- CreateEnum
CREATE TYPE "ModelingPreference" AS ENUM ('ECOMMERCE', 'LOOKBOOK', 'STREETWEAR', 'FASHION_CAMPAIGN', 'EDITORIAL');

-- CreateEnum
CREATE TYPE "Industry" AS ENUM ('FOOD_DRINKS', 'TELECOM', 'BANKING', 'CARS', 'BEAUTY', 'FASHION', 'TECH', 'RETAIL', 'HOSPITALITY', 'OTHER');

-- CreateEnum
CREATE TYPE "ContentType" AS ENUM ('UGC', 'PRODUCT_PRESENTATION', 'LIFESTYLE', 'REVIEW', 'TUTORIAL', 'LIVE');

-- CreateEnum
CREATE TYPE "CreditBilling" AS ENUM ('LEAD', 'SUPPORTING', 'FEATURED', 'BACKGROUND');

-- AlterTable
ALTER TABLE "ExternalCredit" ADD COLUMN     "billing" "CreditBilling",
ADD COLUMN     "projectTypeKey" TEXT;

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN     "actingExperience" "ExperienceLevel",
ADD COLUMN     "actingGenres" "ActingGenre"[] DEFAULT ARRAY[]::"ActingGenre"[],
ADD COLUMN     "commercialExperience" "ExperienceLevel",
ADD COLUMN     "contentTypes" "ContentType"[] DEFAULT ARRAY[]::"ContentType"[],
ADD COLUMN     "facialHair" "FacialHair",
ADD COLUMN     "modelingExperience" "ExperienceLevel",
ADD COLUMN     "modelingPreferences" "ModelingPreference"[] DEFAULT ARRAY[]::"ModelingPreference"[],
ADD COLUMN     "nationality" TEXT,
ADD COLUMN     "onCameraSpeaking" BOOLEAN,
ADD COLUMN     "preferredIndustries" "Industry"[] DEFAULT ARRAY[]::"Industry"[],
ADD COLUMN     "remoteWork" BOOLEAN,
ADD COLUMN     "rolePreferences" "RolePreference"[] DEFAULT ARRAY[]::"RolePreference"[],
ADD COLUMN     "specializations" "TalentSpecialization"[] DEFAULT ARRAY[]::"TalentSpecialization"[],
ADD COLUMN     "workSchedule" "WorkSchedule";


-- CHECK: nationality is two upper-case letters (the list itself is checked by the API)
ALTER TABLE "TalentProfile"
  ADD CONSTRAINT "TalentProfile_nationality_format"
  CHECK ("nationality" IS NULL OR "nationality" ~ '^[A-Z]{2}$')
  NOT VALID;
ALTER TABLE "TalentProfile" VALIDATE CONSTRAINT "TalentProfile_nationality_format";
