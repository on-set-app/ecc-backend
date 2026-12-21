-- UX phase, step B3b: more measurements, the voice sample, producer profile
-- fields and archived projects (docs/ux-phase/B3b-profile-extras.md).
--
-- What changes (additive only: no stored value is rewritten, and old builds
-- never read or write these):
--   1. TalentProfile gains inseamCm, shouldersCm and topSize (the existing
--      ClothingSize type). Null on every existing row: "never set".
--   2. MediaAsset: AUDIO is back as the talent's one voice sample, which
--      never carries a dialect. A partial unique index keeps at most one live
--      voice sample per talent (the same shape as the showreel and intro
--      indexes). It leaves out rows with a dialect: the retired per-dialect
--      samples. 20261124150000_retire_voice_over soft-deleted them, but the
--      revision it shipped with still took them until it was replaced, so
--      a talent may hold live ones, several even; they are left as they are
--      and the index cannot meet them.
--   3. ProducerProfile gains country (ISO 3166-1 alpha-2; the column default
--      'EG' is what existing rows read: all of them have an Egyptian
--      governorate) and portfolioLinks (empty list).
--   4. Project gains archivedAt, set while the producer has taken a live
--      project back to the drafts. It counts only on a DRAFT (the API reads
--      it no other way and clears it when the project leaves the drafts);
--      no CHECK, so a revision that predates it can still move the row.
--
-- The new columns have constant defaults: since Postgres 11 that is a catalog
-- change, with no table rewrite. The lock timeout makes a busy table fail the
-- deploy fast instead of queueing every query behind it.
--
-- Hand-written parts (Prisma does not model CHECK constraints or partial
-- indexes, so schema.prisma only carries comments and this is not drift):
-- the voice-sample index and the country CHECK.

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

-- At most one live voice sample per talent (a legacy dialect sample is not one)
CREATE UNIQUE INDEX IF NOT EXISTS "MediaAsset_talentId_voice_key"
  ON "MediaAsset"("talentId")
  WHERE "kind" = 'AUDIO' AND "dialect" IS NULL AND "deletedAt" IS NULL;
