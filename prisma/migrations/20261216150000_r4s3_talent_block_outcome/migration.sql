-- =============================================================================
-- Round 4 set 3 follow-up — what a block did, on its TalentProducerBlock row
-- (GET /v1/admin/talent-blocks; src/modules/talent/block/block-outcome.ts).
--   * withdrawnApplications, declinedBookings, declinedInvitations,
--     closedThreads: the cascade counts, totalled over every block request
--     on the pair while the row lives. Nullable, and NOT backfilled: no
--     earlier run was recorded, so existing rows stay null ("before this
--     change").
--   * reportId: the report the latest alsoReport run filed or matched.
--     Nullable, foreign key to Report, ON DELETE SET NULL. Backfilled below
--     where the data says which report that was.
-- Schema part generated with `prisma migrate diff`; the CHECK and the
-- backfill appended by hand. Additive only: nothing existing is changed or
-- removed.
-- =============================================================================

-- AlterTable
ALTER TABLE "TalentProducerBlock" ADD COLUMN     "closedThreads" INTEGER,
ADD COLUMN     "declinedBookings" INTEGER,
ADD COLUMN     "declinedInvitations" INTEGER,
ADD COLUMN     "reportId" TEXT,
ADD COLUMN     "withdrawnApplications" INTEGER;

-- CreateIndex
CREATE INDEX "TalentProducerBlock_reportId_idx" ON "TalentProducerBlock"("reportId");

-- AddForeignKey
ALTER TABLE "TalentProducerBlock" ADD CONSTRAINT "TalentProducerBlock_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The four counts are written together: all null (a row from before this
-- change) or all set and not negative. The admin row maps them to one
-- `cascade` object or null. Prisma does not model CHECK constraints, so this
-- is invisible to schema drift. Every existing row is all null, so it holds.
DO $$ BEGIN
  ALTER TABLE "TalentProducerBlock" ADD CONSTRAINT "TalentProducerBlock_cascade_counts" CHECK (
    num_nulls("withdrawnApplications", "declinedBookings", "declinedInvitations", "closedThreads") = 4
    OR (
      num_nulls("withdrawnApplications", "declinedBookings", "declinedInvitations", "closedThreads") = 0
      AND LEAST("withdrawnApplications", "declinedBookings", "declinedInvitations", "closedThreads") >= 0
    )
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;


-- ---- Backfill (re-runnable; test/integration/talent-block-outcome-migration
-- ---- runs everything below this line again) ---------------------------------

-- reportId for blocks made before this change, only where the data proves
-- which report the code would have stored: the latest alsoReport run's.
--
-- Only a block files a BLOCK report, and the row lives from its createdAt
-- until an unblock deletes it. So a BLOCK report from this talent's user on
-- this producer, created at or after the row's createdAt, was filed by an
-- alsoReport run on this very row. When the latest report of ANY source from
-- that user on that producer in that window is such a BLOCK report, it is
-- the one the latest alsoReport run returned: a later run either filed a
-- newer report or matched an undecided one, and while a report is undecided
-- no other report can be filed (Report_reporter_subject_open_key).
--
-- Left null (unknown, not guessed): a block whose latest alsoReport run
-- matched a DIRECT report, or matched a report still open from before the
-- row's createdAt (an earlier block of the same pair, since unblocked); and
-- any window whose latest report is DIRECT. Rows that already have a
-- reportId are not touched.
WITH latest AS (
  SELECT DISTINCT ON (b."talentId", b."producerId")
         b."talentId", b."producerId", r."id" AS "reportId", r."source"
  FROM "TalentProducerBlock" b
  JOIN "TalentProfile" t ON t."id" = b."talentId"
  JOIN "Report" r
    ON r."reporterId" = t."userId"
   AND r."subjectType" = 'PRODUCER_PROFILE'
   AND r."subjectId" = b."producerId"
   AND r."createdAt" >= b."createdAt"
  WHERE b."reportId" IS NULL
  ORDER BY b."talentId", b."producerId", r."createdAt" DESC, r."id" DESC
)
UPDATE "TalentProducerBlock" b
SET "reportId" = latest."reportId"
FROM latest
WHERE latest."source" = 'BLOCK'
  AND b."talentId" = latest."talentId"
  AND b."producerId" = latest."producerId"
  AND b."reportId" IS NULL;
