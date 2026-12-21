-- Talent profile phase, step B1: new talent data (docs/profile-phase/B1-talent-data.md).
--
-- What changes (additive only; old builds never read or write these):
--   1. ShotType gains NATURAL (ADD VALUE, appended; nothing below uses it).
--   2. TalentProfile gains the playing age, training, recent brands, the
--      "not open to" chips, chest / waist / hips and the availability status
--      with its busy-until day. Every column is nullable or has a default, so
--      existing rows read "never set": OPEN, no day, empty lists, null numbers.
--   3. MediaAsset gains isIntro, the intro video.
--
-- Hand-written parts (Prisma does not model CHECK constraints or partial
-- indexes, so schema.prisma only carries comments and this is not drift):
--   - the playing age is both-or-neither, with min <= max;
--   - busyUntil is set exactly while availabilityStatus is BUSY;
--   - isIntro only on a VIDEO, and never together with isShowreel;
--   - at most one live intro per talent (a partial unique index, the same
--     shape as 20260806090000_media_showreel_unique), so two concurrent
--     designations cannot both win.
-- Every existing row satisfies the CHECKs (the new columns are null / OPEN /
-- false), so validation cannot fail. NOT VALID + VALIDATE saves no lock time
-- here: the ADD COLUMNs above already hold ACCESS EXCLUSIVE on both tables
-- until this migration commits. It only follows the repo's pattern for CHECKs.

-- CreateEnum
CREATE TYPE "AvailabilityStatus" AS ENUM ('OPEN', 'BUSY', 'NOT_LOOKING');

-- AlterEnum
ALTER TYPE "ShotType" ADD VALUE IF NOT EXISTS 'NATURAL';

-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN     "isIntro" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN     "availabilityStatus" "AvailabilityStatus" NOT NULL DEFAULT 'OPEN',
ADD COLUMN     "busyUntil" DATE,
ADD COLUMN     "chestCm" INTEGER,
ADD COLUMN     "hipsCm" INTEGER,
ADD COLUMN     "notOpenTo" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "playingAgeMax" INTEGER,
ADD COLUMN     "playingAgeMin" INTEGER,
ADD COLUMN     "recentBrands" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "training" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "waistCm" INTEGER;

-- CHECK: playing age both-or-neither, min <= max
ALTER TABLE "TalentProfile"
  ADD CONSTRAINT "TalentProfile_playing_age_pair"
  CHECK (
    ("playingAgeMin" IS NULL) = ("playingAgeMax" IS NULL)
    AND ("playingAgeMin" IS NULL OR "playingAgeMin" <= "playingAgeMax")
  )
  NOT VALID;
ALTER TABLE "TalentProfile" VALIDATE CONSTRAINT "TalentProfile_playing_age_pair";

-- CHECK: busyUntil exactly while BUSY
ALTER TABLE "TalentProfile"
  ADD CONSTRAINT "TalentProfile_busy_until_with_busy"
  CHECK (("availabilityStatus" = 'BUSY') = ("busyUntil" IS NOT NULL))
  NOT VALID;
ALTER TABLE "TalentProfile" VALIDATE CONSTRAINT "TalentProfile_busy_until_with_busy";

-- CHECK: the intro is a video, and never also the showreel
ALTER TABLE "MediaAsset"
  ADD CONSTRAINT "MediaAsset_intro_video_only"
  CHECK (NOT "isIntro" OR "kind" = 'VIDEO')
  NOT VALID;
ALTER TABLE "MediaAsset" VALIDATE CONSTRAINT "MediaAsset_intro_video_only";

ALTER TABLE "MediaAsset"
  ADD CONSTRAINT "MediaAsset_intro_not_showreel"
  CHECK (NOT ("isIntro" AND "isShowreel"))
  NOT VALID;
ALTER TABLE "MediaAsset" VALIDATE CONSTRAINT "MediaAsset_intro_not_showreel";

-- At most one live intro per talent
CREATE UNIQUE INDEX IF NOT EXISTS "MediaAsset_talentId_intro_key"
  ON "MediaAsset"("talentId")
  WHERE "isIntro" AND "deletedAt" IS NULL;
