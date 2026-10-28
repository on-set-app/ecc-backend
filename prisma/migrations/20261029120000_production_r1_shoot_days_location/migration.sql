-- Production round 1 — short films, separate shoot days, map pin, pay status.
--
-- Every statement is idempotent so a partially-applied run can be replayed
-- without hand repair (same rule as the ON-SET migrations).

-- ---------------------------------------------------------------------------
-- 1. ProjectType.SHORT_FILM
-- ---------------------------------------------------------------------------
ALTER TYPE "ProjectType" ADD VALUE IF NOT EXISTS 'SHORT_FILM';

-- ---------------------------------------------------------------------------
-- 2. Project.shootMode + Project.shootDays
-- ---------------------------------------------------------------------------
-- RANGE is what every existing project already is: a continuous window.
-- shootStart/shootEnd stay authoritative for the window in both modes (the
-- server derives them = min/max of shootDays in DAYS mode), so nothing that
-- reads them needs a backfill.
DO $$ BEGIN
  CREATE TYPE "ShootMode" AS ENUM ('RANGE', 'DAYS');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "shootMode" "ShootMode" NOT NULL DEFAULT 'RANGE';
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "shootDays" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- ---------------------------------------------------------------------------
-- 3. Project.lat / Project.lng — private like addressLine
-- ---------------------------------------------------------------------------
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "lat" DOUBLE PRECISION;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "lng" DOUBLE PRECISION;

-- ---------------------------------------------------------------------------
-- 4. Role pay status: PAID / UNPAID only from now on (decision 6)
-- ---------------------------------------------------------------------------
-- DEFERRED and BARTER stay in the enum (no PG enum rebuild); no client can
-- write them any more, and legacy rows read as UNPAID. Both were already
-- non-PAID, so payAmountEgp is NULL on every affected row.
UPDATE "Role" SET "payStatus" = 'UNPAID' WHERE "payStatus" IN ('DEFERRED', 'BARTER');
