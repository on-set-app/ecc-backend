-- ============================================================
-- Migration: drop AR/EN dual fields — consolidate to single
-- title + description columns on Project and Role.
--
-- Strategy (per-table, same transaction block):
--   1. ADD new column (nullable initially)
--   2. BACKFILL from COALESCE(ar_col, en_col)
--   3. SET NOT NULL
--   4. DROP old columns
--
-- This is dev-only; no production data exists. The COALESCE is
-- defensive in case the dev DB has any partial state.
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- Project.title
-- ────────────────────────────────────────────────────────────
ALTER TABLE "Project" ADD COLUMN "title" TEXT;
UPDATE "Project" SET "title" = COALESCE("titleAr", "titleEn", '');
ALTER TABLE "Project" ALTER COLUMN "title" SET NOT NULL;
ALTER TABLE "Project" DROP COLUMN "titleAr";
ALTER TABLE "Project" DROP COLUMN "titleEn";

-- ────────────────────────────────────────────────────────────
-- Project.description
-- ────────────────────────────────────────────────────────────
ALTER TABLE "Project" ADD COLUMN "description" TEXT;
UPDATE "Project" SET "description" = COALESCE("descriptionAr", "descriptionEn", '');
ALTER TABLE "Project" ALTER COLUMN "description" SET NOT NULL;
ALTER TABLE "Project" DROP COLUMN "descriptionAr";
ALTER TABLE "Project" DROP COLUMN "descriptionEn";

-- ────────────────────────────────────────────────────────────
-- Role.title
-- ────────────────────────────────────────────────────────────
ALTER TABLE "Role" ADD COLUMN "title" TEXT;
UPDATE "Role" SET "title" = COALESCE("titleAr", "titleEn", '');
ALTER TABLE "Role" ALTER COLUMN "title" SET NOT NULL;
ALTER TABLE "Role" DROP COLUMN "titleAr";
ALTER TABLE "Role" DROP COLUMN "titleEn";

-- ────────────────────────────────────────────────────────────
-- Role.description
-- ────────────────────────────────────────────────────────────
ALTER TABLE "Role" ADD COLUMN "description" TEXT;
UPDATE "Role" SET "description" = COALESCE("descriptionAr", "descriptionEn", '');
ALTER TABLE "Role" ALTER COLUMN "description" SET NOT NULL;
ALTER TABLE "Role" DROP COLUMN "descriptionAr";
ALTER TABLE "Role" DROP COLUMN "descriptionEn";
