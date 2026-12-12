-- Production round 4 set 2 (S2-C, owner decision 2026-12-12): the Calendar is
-- removed. TalentUnavailableDay held the days a talent blocked themselves;
-- nothing reads or writes it any more (the /v1/talents/me/unavailable-days
-- routes and the schedule clash checks are gone), so the table is dropped.
--
-- Destructive and not reversible: every blocked day is deleted with the table,
-- which is the decision — the data has no other use. Its unique index
-- (talentId, date) goes with it. It used no enum type of its own.
--
-- Generated with `prisma migrate diff` against a database at the previous head.

-- DropForeignKey
ALTER TABLE "TalentUnavailableDay" DROP CONSTRAINT "TalentUnavailableDay_talentId_fkey";

-- DropTable
DROP TABLE "TalentUnavailableDay";
