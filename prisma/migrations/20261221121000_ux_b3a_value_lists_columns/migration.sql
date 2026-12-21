-- UX phase B3a: value lists (docs/ux-phase/B3a-value-lists.md). Step 2 of 2:
-- the new columns, their CHECKs, and a skill taxonomy revision bump. No
-- stored value is rewritten (the old values stay valid; mapping them is a
-- separate, later migration).
--
-- Hand-written parts (Prisma does not model CHECK constraints, so
-- schema.prisma only carries comments and this is not drift):
--   - availableFrom only with LIMITED or NOT_AVAILABLE;
--   - travelGovernorates non-empty exactly when SELECTED_GOVERNORATES.
-- Every row satisfies both, old values included: the new columns start empty
-- and the old values (BUSY, NOT_LOOKING, INTERNATIONAL) need neither. Each
-- CHECK is added NOT VALID and then validated, the repo's pattern; here it
-- saves no lock time, because the ADD COLUMNs already hold ACCESS EXCLUSIVE
-- on "TalentProfile" until this migration commits.
-- The lock timeout makes a busy table fail the deploy fast instead of
-- queueing every query behind it.

SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "BodyBuild" AS ENUM ('SLIM', 'AVERAGE', 'ATHLETIC', 'BROAD');

-- AlterTable
ALTER TABLE "Role" ADD COLUMN     "accentLevel" TEXT,
ADD COLUMN     "build" "BodyBuild",
ADD COLUMN     "clothingSize" "ClothingSize",
ADD COLUMN     "experienceLevel" TEXT,
ADD COLUMN     "eyeColor" "EyeColor",
ADD COLUMN     "hairColor" "HairColor",
ADD COLUMN     "languageLevel" TEXT,
ADD COLUMN     "licenceLevel" TEXT,
ADD COLUMN     "professionalLevel" TEXT,
ADD COLUMN     "stuntLevel" TEXT;

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN     "availableFrom" DATE,
ADD COLUMN     "build" "BodyBuild",
ADD COLUMN     "travelGovernorates" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CHECK: availableFrom only with LIMITED or NOT_AVAILABLE
ALTER TABLE "TalentProfile"
  ADD CONSTRAINT "TalentProfile_available_from_with_status"
  CHECK (
    "availableFrom" IS NULL
    OR "availabilityStatus" IN ('LIMITED', 'NOT_AVAILABLE')
  )
  NOT VALID;
ALTER TABLE "TalentProfile" VALIDATE CONSTRAINT "TalentProfile_available_from_with_status";

-- CHECK: travelGovernorates non-empty exactly when SELECTED_GOVERNORATES
ALTER TABLE "TalentProfile"
  ADD CONSTRAINT "TalentProfile_travel_governorates_with_selected"
  CHECK (
    COALESCE("travelReadiness" = 'SELECTED_GOVERNORATES', false)
    = (COALESCE(cardinality("travelGovernorates"), 0) > 0)
  )
  NOT VALID;
ALTER TABLE "TalentProfile" VALIDATE CONSTRAINT "TalentProfile_travel_governorates_with_selected";

-- Skill taxonomy revision: the level scales changed (new rungs, the STUNT and
-- ACCENT scales, legacy levels listed). Phones keep their copy until the
-- revision moves, so it moves once here. The ETag also carries a tag of the
-- served scales (skillTaxonomyEtag), so a copy fetched from the previous API
-- revision during the rollout is refreshed too.
UPDATE "SkillTaxonomyMeta"
SET "revision" = "revision" + 1, "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 1;
