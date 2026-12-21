-- Talent profile phase, step B4: readiness per tab (docs/profile-phase/B4-readiness.md).
--
-- What changes (additive only; old builds never read or write these):
--   1. A "ProfileTab" enum (ACTING, COMMERCIAL, MODELING), the shared
--      ProfileTabValues.
--   2. TalentProfile."readyTabs": the tabs the talent is ready for. A ranking
--      input (match score cap, ready-first producer search), recomputed by the
--      API in the same transaction as every write to one of its inputs. A GIN
--      index serves the search's `"readyTabs" @> ARRAY[tab]` split.
--   3. TalentProfile."sectionsSavedAt": ISO stamps of the sections whose
--      answer can be "none" ({lookChanges?, recentBrands?, notOpenTo?}). The
--      profile write stamps a section whenever it carries that key.
--
-- Backfill:
--   - readyTabs stays '{}' (nobody is ready). That is exact only while B1
--     (20261219150000_profile_talent_data) ships in the same release: every
--     tab needs at least one B1 input (Acting a playing age and a training
--     entry, Modeling chest / waist / hips), null or empty on every row
--     until B1's API is live, and Commercial needs sections saved. If B1
--     went live first, run `pnpm data:resync-ready-tabs` once after this
--     migration (it is idempotent; --dry-run counts what it would change).
--   - sectionsSavedAt stamps each of lookChanges, recentBrands and notOpenTo
--     with "updatedAt" where that list is already non-empty: those talents
--     evidently answered the section. An empty list may never have been
--     asked, so it stays unstamped. The format matches JavaScript's
--     toISOString(); "updatedAt" is UTC.
--
-- Order: the backfill UPDATE runs before the GIN index is built, so the
-- update does not maintain an index it does not need. The index stays in
-- this migration (no migration in this repo builds an index CONCURRENTLY).

-- CreateEnum
CREATE TYPE "ProfileTab" AS ENUM ('ACTING', 'COMMERCIAL', 'MODELING');

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN     "readyTabs" "ProfileTab"[] DEFAULT ARRAY[]::"ProfileTab"[],
ADD COLUMN     "sectionsSavedAt" JSONB NOT NULL DEFAULT '{}';

-- Backfill: the sections talents already answered with a non-empty list.
UPDATE "TalentProfile"
SET "sectionsSavedAt" = "sectionsSavedAt" || jsonb_strip_nulls(
      jsonb_build_object(
        'lookChanges',
        CASE WHEN cardinality("lookChanges") > 0
             THEN to_char("updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
        'recentBrands',
        CASE WHEN jsonb_typeof("recentBrands") = 'array'
                  AND jsonb_array_length("recentBrands") > 0
             THEN to_char("updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
        'notOpenTo',
        CASE WHEN cardinality("notOpenTo") > 0
             THEN to_char("updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END
      )
    )
WHERE cardinality("lookChanges") > 0
   OR (jsonb_typeof("recentBrands") = 'array'
       AND jsonb_array_length("recentBrands") > 0)
   OR cardinality("notOpenTo") > 0;

-- CreateIndex
CREATE INDEX "TalentProfile_readyTabs_idx" ON "TalentProfile" USING GIN ("readyTabs");
