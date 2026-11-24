-- Production round 2 (decision 14): a role may ask for a height range and/or
-- a weight range. Four nullable ints, each side optional; NULL = the role does
-- not constrain that side. Bounds (100–230 cm, 30–200 kg, min <= max) live in
-- the role DTOs and the service's merged-state check, like ageMin/ageMax.
-- Additive only: existing roles read as "no look asked for".

-- AlterTable
ALTER TABLE "Role" ADD COLUMN     "heightMaxCm" INTEGER,
ADD COLUMN     "heightMinCm" INTEGER,
ADD COLUMN     "weightMaxKg" INTEGER,
ADD COLUMN     "weightMinKg" INTEGER;
