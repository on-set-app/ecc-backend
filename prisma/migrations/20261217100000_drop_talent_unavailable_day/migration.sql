-- =============================================================================
-- Round 4 follow-up — drop the Calendar's TalentUnavailableDay table.
-- -----------------------------------------------------------------------------
-- Round 4 set 2 removed the talent calendar (blocked days) and the clash checks
-- built on it. The table was kept for one release because the migrate job runs
-- before the traffic switch, and the revision before set 2 still read it. The
-- revision now in production (main f09b6bd, deployed 2026-12-17) never reads or
-- writes it, so it can go. The rows are blocked days nobody can see or edit any
-- more: losing them is by design.
-- Generated with `prisma migrate diff`.
-- =============================================================================

-- DropForeignKey
ALTER TABLE "TalentUnavailableDay" DROP CONSTRAINT "TalentUnavailableDay_talentId_fkey";

-- DropTable
DROP TABLE "TalentUnavailableDay";
