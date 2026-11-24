-- Production round 2 (decision 6): a project's city and governorate are
-- optional until submit. The wizard asks for the location on its second step,
-- so a draft opens without one; ProjectService.submit refuses a project
-- missing either (PROJECT_LOCATION_REQUIRED). Existing rows all carry both, so
-- nothing is backfilled. Additive only (constraint relaxed, no data change).

-- AlterTable
ALTER TABLE "Project" ALTER COLUMN "city" DROP NOT NULL,
ALTER COLUMN "governorate" DROP NOT NULL;
