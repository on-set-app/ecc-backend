-- Drift repair: the Sprint 8 two-way rating rework (RatingDirection,
-- Rating.bookingId/producerId/flagged, cached ratingAvg/ratingCount on both
-- profiles, REVIEW_RECEIVED notification, Report FK/index renames) reached
-- the dev database through `prisma db push` and never got a migration.
-- Migration history therefore could not reproduce the live schema, and a
-- deploy to a fresh database built a Rating table the code cannot query.
-- Caught by the Phase 4 fresh-DB replay: the first migration to reference
-- Rating.direction failed on a database built from history alone.
--
-- Every statement is guarded so this is a no-op on databases that already
-- carry the pushed schema (dev) and a full repair on ones built from
-- history (fresh deploys, CI shadow databases).

-- Rating direction enum ------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE "RatingDirection" AS ENUM ('PRODUCER_RATES_TALENT', 'TALENT_RATES_PRODUCER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'REVIEW_RECEIVED';

-- Cached reputation aggregates ----------------------------------------------
ALTER TABLE "TalentProfile" ADD COLUMN IF NOT EXISTS "ratingAvg" DOUBLE PRECISION DEFAULT 0;
ALTER TABLE "TalentProfile" ADD COLUMN IF NOT EXISTS "ratingCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ProducerProfile" ADD COLUMN IF NOT EXISTS "ratingAvg" DOUBLE PRECISION DEFAULT 0;
ALTER TABLE "ProducerProfile" ADD COLUMN IF NOT EXISTS "ratingCount" INTEGER NOT NULL DEFAULT 0;

-- Rating table: one-way (raterId) → two-way (booking + direction) -----------
-- Legacy one-way rows cannot be carried forward automatically: the two-way
-- model keys on bookingId, and the old shape stored no booking reference to
-- derive it from. An empty legacy table converts cleanly; a populated one
-- ABORTS rather than destroying reviews silently. Every database we know of
-- reached the new shape via `db push` long ago, so this is expected to be a
-- no-op — but "expected" is not a guarantee the SQL can make, and the
-- NOT NULL columns added below cannot be applied over legacy rows anyway.
DO $$
DECLARE
  legacy_rows bigint;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Rating' AND column_name = 'raterId'
  ) THEN
    EXECUTE 'SELECT count(*) FROM "Rating"' INTO legacy_rows;
    IF legacy_rows > 0 THEN
      RAISE EXCEPTION
        'Rating holds % legacy one-way row(s) that this migration cannot convert. Archive or migrate them to the two-way (bookingId, direction) shape, then re-run.', legacy_rows;
    END IF;
    ALTER TABLE "Rating" DROP COLUMN "raterId";
  END IF;
END $$;

ALTER TABLE "Rating" ADD COLUMN IF NOT EXISTS "bookingId" TEXT NOT NULL;
ALTER TABLE "Rating" ADD COLUMN IF NOT EXISTS "producerId" TEXT NOT NULL;
ALTER TABLE "Rating" ADD COLUMN IF NOT EXISTS "direction" "RatingDirection" NOT NULL;
ALTER TABLE "Rating" ADD COLUMN IF NOT EXISTS "flagged" BOOLEAN NOT NULL DEFAULT false;

DROP INDEX IF EXISTS "Rating_talentId_idx";
DROP INDEX IF EXISTS "Rating_talentId_raterId_key";

CREATE INDEX IF NOT EXISTS "Rating_talentId_direction_idx" ON "Rating"("talentId", "direction");
CREATE INDEX IF NOT EXISTS "Rating_producerId_direction_idx" ON "Rating"("producerId", "direction");
CREATE INDEX IF NOT EXISTS "Rating_bookingId_idx" ON "Rating"("bookingId");
CREATE UNIQUE INDEX IF NOT EXISTS "Rating_bookingId_direction_key" ON "Rating"("bookingId", "direction");

DO $$ BEGIN
  ALTER TABLE "Rating" ADD CONSTRAINT "Rating_bookingId_fkey"
    FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "Rating" ADD CONSTRAINT "Rating_producerId_fkey"
    FOREIGN KEY ("producerId") REFERENCES "ProducerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Report: FK + index names realigned to Prisma's generated conventions ------
ALTER TABLE "Report" DROP CONSTRAINT IF EXISTS "Report_reporter_fk";
ALTER TABLE "Report" DROP CONSTRAINT IF EXISTS "Report_resolver_fk";

DO $$ BEGIN
  ALTER TABLE "Report" ADD CONSTRAINT "Report_reporterId_fkey"
    FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "Report" ADD CONSTRAINT "Report_resolvedBy_fkey"
    FOREIGN KEY ("resolvedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- A missing index raises undefined_table (42P01), not undefined_object, so
-- these rename only when the old name is actually present.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = 'Report_reporter_createdAt_idx') THEN
    ALTER INDEX "Report_reporter_createdAt_idx" RENAME TO "Report_reporterId_createdAt_idx";
  END IF;
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = 'Report_subject_status_idx') THEN
    ALTER INDEX "Report_subject_status_idx" RENAME TO "Report_subjectType_subjectId_status_idx";
  END IF;
END $$;
