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
--   - readyTabs stays '{}' (nobody is ready), and that is exact, not a
--     placeholder: every tab needs at least one input that is new in this
--     phase and has no value on any row yet. ACTING needs a playing age and a
--     training entry, and MODELING needs chest / waist / hips: B1 columns
--     (20261219150000_profile_talent_data, the same release), null or empty
--     on every row. COMMERCIAL needs the recent-brands and not-open-to
--     sections saved, which only writes from now on stamp.
--   - sectionsSavedAt.lookChanges is stamped with "updatedAt" on profiles
--     whose lookChanges is already non-empty: those talents evidently
--     answered the section. An empty list may never have been asked, so it
--     stays unstamped, and so do recentBrands and notOpenTo (new fields).
--     The format matches JavaScript's toISOString(); "updatedAt" is UTC.

-- CreateEnum
CREATE TYPE "ProfileTab" AS ENUM ('ACTING', 'COMMERCIAL', 'MODELING');

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN     "readyTabs" "ProfileTab"[] DEFAULT ARRAY[]::"ProfileTab"[],
ADD COLUMN     "sectionsSavedAt" JSONB NOT NULL DEFAULT '{}';

-- CreateIndex
CREATE INDEX "TalentProfile_readyTabs_idx" ON "TalentProfile" USING GIN ("readyTabs");

-- Backfill: the look-changes section of talents who already answered it.
UPDATE "TalentProfile"
SET "sectionsSavedAt" = jsonb_build_object(
      'lookChanges',
      to_char("updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    )
WHERE cardinality("lookChanges") > 0;
