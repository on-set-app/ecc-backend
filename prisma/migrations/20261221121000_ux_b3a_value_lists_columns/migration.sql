-- UX phase B3a: value lists (docs/ux-phase/B3a-value-lists.md). Step 2 of 3:
-- the new columns and their CHECKs. The mapping of old values is the next
-- migration (20261221122000_ux_b3a_value_lists_mapping).
--
-- Hand-written parts (Prisma does not model CHECK constraints, so
-- schema.prisma only carries comments and this is not drift):
--   - availableFrom only with LIMITED or NOT_AVAILABLE;
--   - travelGovernorates non-empty exactly when SELECTED_GOVERNORATES.
-- Every row satisfies both when they are added (the new columns are empty
-- and no row holds a new value yet). NOT VALID + VALIDATE follows the repo's
-- pattern for CHECKs.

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
