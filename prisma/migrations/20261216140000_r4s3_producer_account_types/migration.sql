-- =============================================================================
-- Round 4 set 3 (W5) — producer account types and the sign-up extras.
--   * ProducerAccountGroup enum (AGENCY | PRODUCTION_COMPANY | INDEPENDENT |
--     BRAND) and the admin-managed ProducerAccountType list with its revision
--     row (the skills taxonomy pattern)
--   * ProducerProfile.accountGroup, accountTypeKey (FK to the type key),
--     contactName, jobTitle, about, socialLinks
-- Additive only. The new profile columns are nullable (socialLinks defaults to
-- '[]') so the previous revision keeps writing profiles while this one rolls
-- out; the API derives a missing group from companyType on read.
-- Schema part generated with `prisma migrate diff`; seed and backfill appended
-- by hand.
-- =============================================================================

-- CreateEnum
CREATE TYPE "ProducerAccountGroup" AS ENUM ('AGENCY', 'PRODUCTION_COMPANY', 'INDEPENDENT', 'BRAND');

-- AlterTable
ALTER TABLE "ProducerProfile" ADD COLUMN     "about" TEXT,
ADD COLUMN     "accountGroup" "ProducerAccountGroup",
ADD COLUMN     "accountTypeKey" TEXT,
ADD COLUMN     "contactName" TEXT,
ADD COLUMN     "jobTitle" TEXT,
ADD COLUMN     "socialLinks" JSONB NOT NULL DEFAULT '[]';

-- CreateTable
CREATE TABLE "ProducerAccountType" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "group" "ProducerAccountGroup" NOT NULL,
    "labelAr" TEXT NOT NULL,
    "labelEn" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProducerAccountType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProducerAccountTypeMeta" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProducerAccountTypeMeta_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProducerAccountType_key_key" ON "ProducerAccountType"("key");

-- CreateIndex
CREATE INDEX "ProducerAccountType_group_position_idx" ON "ProducerAccountType"("group", "position");

-- AddForeignKey
ALTER TABLE "ProducerProfile" ADD CONSTRAINT "ProducerProfile_accountTypeKey_fkey" FOREIGN KEY ("accountTypeKey") REFERENCES "ProducerAccountType"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Exactly one revision row. Prisma does not model CHECK constraints, so this
-- is invisible to schema drift.
DO $$ BEGIN
  ALTER TABLE "ProducerAccountTypeMeta" ADD CONSTRAINT "ProducerAccountTypeMeta_single_row" CHECK ("id" = 1);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ---- Seed (PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED in
-- ---- src/shared/taxonomy/producer-account-types.ts: each group's default) ---
INSERT INTO "ProducerAccountType" ("id", "key", "group", "labelAr", "labelEn", "position", "archivedAt", "updatedAt") VALUES
  ('pat_media_production_house', 'MEDIA_PRODUCTION_HOUSE', 'PRODUCTION_COMPANY', 'شركة إنتاج فني', 'Media Production House', 0, NULL, CURRENT_TIMESTAMP),
  ('pat_advertising_agency', 'ADVERTISING_AGENCY', 'AGENCY', 'وكالة إعلانات', 'Advertising Agency', 0, NULL, CURRENT_TIMESTAMP),
  ('pat_producer', 'PRODUCER', 'INDEPENDENT', 'منتج', 'Producer', 0, NULL, CURRENT_TIMESTAMP),
  ('pat_brand', 'BRAND', 'BRAND', 'براند', 'Brand', 0, NULL, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

INSERT INTO "ProducerAccountTypeMeta" ("id", "revision", "updatedAt") VALUES (1, 1, CURRENT_TIMESTAMP) ON CONFLICT DO NOTHING;

-- ---- Backfill (re-runnable; test/integration/producer-account-types-migration
-- ---- runs everything below this line again) ---------------------------------

-- The group follows the set-2 company type: studio, agency, freelance, brand.
-- That also repairs a row an older revision changed during the rollout: it
-- moves companyType but leaves the stored group behind, and companyType (the
-- newer write) wins. A legacy value outside those four says nothing: the
-- stored group stays, and a row without one goes by its entity type (a
-- person is an independent professional, anything else a production
-- company). The API reads rows the same way (accountGroupOf).
UPDATE "ProducerProfile" p
SET "accountGroup" = g."group"
FROM (
  SELECT "id",
    (CASE "companyType"
      WHEN 'studio' THEN 'PRODUCTION_COMPANY'
      WHEN 'agency' THEN 'AGENCY'
      WHEN 'freelance' THEN 'INDEPENDENT'
      WHEN 'brand' THEN 'BRAND'
      ELSE COALESCE("accountGroup"::text,
        CASE "entityType"
          WHEN 'INDIVIDUAL' THEN 'INDEPENDENT'
          ELSE 'PRODUCTION_COMPANY'
        END)
    END)::"ProducerAccountGroup" AS "group"
  FROM "ProducerProfile"
) g
WHERE g."id" = p."id"
  AND p."accountGroup" IS DISTINCT FROM g."group";

-- Every profile starts on its group's default type. A key that is missing or
-- belongs to another group (the group just moved above) is reset; a type of
-- the profile's own group, archived or not, stays.
UPDATE "ProducerProfile" p
SET "accountTypeKey" = CASE p."accountGroup"
      WHEN 'PRODUCTION_COMPANY' THEN 'MEDIA_PRODUCTION_HOUSE'
      WHEN 'AGENCY' THEN 'ADVERTISING_AGENCY'
      WHEN 'INDEPENDENT' THEN 'PRODUCER'
      WHEN 'BRAND' THEN 'BRAND'
    END
WHERE p."accountGroup" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "ProducerAccountType" t
    WHERE t."key" = p."accountTypeKey"
      AND t."group" = p."accountGroup"
  );
