-- UX phase, step B3b: more measurements, the voice sample, producer profile
-- fields and archived projects (docs/ux-phase/B3b-profile-extras.md).
--
-- What changes (additive only: no stored value is rewritten, and old builds
-- never read or write these):
--   1. TalentProfile gains inseamCm, shouldersCm and topSize (the existing
--      ClothingSize type). Null on every existing row: "never set".
--   2. MediaAsset: AUDIO is back as the talent's one voice sample. A partial
--      unique index keeps at most one live AUDIO row per talent (the same
--      shape as the showreel and intro indexes). It should meet no live
--      AUDIO row at all: 20261124150000_retire_voice_over soft-deleted every
--      one, and no write path has taken AUDIO since. Should two live rows of
--      one talent exist anyway, the index build fails and the deploy stops:
--      nothing is soft-deleted here (the PR has the query to check first).
--   3. ProducerProfile gains country (ISO 3166-1 alpha-2; the column default
--      'EG' is what existing rows read: all of them have an Egyptian
--      governorate) and portfolioLinks (empty list).
--   4. Project gains archivedAt, set while the producer has taken a live
--      project back to the drafts. A CHECK keeps it null unless the status is
--      DRAFT; every existing row has it null, so validation cannot fail.
--
-- The new columns have constant defaults: since Postgres 11 that is a catalog
-- change, with no table rewrite. The lock timeout makes a busy table fail the
-- deploy fast instead of queueing every query behind it.
--
-- Hand-written parts (Prisma does not model CHECK constraints or partial
-- indexes, so schema.prisma only carries comments and this is not drift):
-- the voice-sample index, the country CHECK and the archivedAt CHECK.

SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "ProducerProfile" ADD COLUMN     "country" TEXT NOT NULL DEFAULT 'EG',
ADD COLUMN     "portfolioLinks" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "archivedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN     "inseamCm" INTEGER,
ADD COLUMN     "shouldersCm" INTEGER,
ADD COLUMN     "topSize" "ClothingSize";

-- CHECK: country is two upper-case letters (the list itself is checked by the API)
ALTER TABLE "ProducerProfile"
  ADD CONSTRAINT "ProducerProfile_country_format"
  CHECK ("country" ~ '^[A-Z]{2}$')
  NOT VALID;
ALTER TABLE "ProducerProfile" VALIDATE CONSTRAINT "ProducerProfile_country_format";

-- CHECK: only a draft can be archived
ALTER TABLE "Project"
  ADD CONSTRAINT "Project_archived_is_draft"
  CHECK ("archivedAt" IS NULL OR "status" = 'DRAFT')
  NOT VALID;
ALTER TABLE "Project" VALIDATE CONSTRAINT "Project_archived_is_draft";

-- At most one live voice sample per talent
CREATE UNIQUE INDEX IF NOT EXISTS "MediaAsset_talentId_voice_key"
  ON "MediaAsset"("talentId")
  WHERE "kind" = 'AUDIO' AND "deletedAt" IS NULL;
