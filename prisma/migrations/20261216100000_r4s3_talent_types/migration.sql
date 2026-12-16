-- Round 4 set 3 (decisions 1 and 5): talent types → 9.
--
-- What changes:
--   1. TalentCategory gains the four modeling kinds. ADD VALUE only (no
--      rebuild, no rename), appended after the legacy values; picker order
--      lives in src/shared/enums TalentCategoryValues, not here. VOICE_OVER
--      is already in the type and becomes canonical again in the app code.
--      Nothing below uses the new values, so they can be added in this same
--      migration.
--   2. TalentProfile gains "dismissedPrompts" (the one-time prompts the
--      talent said "not now" to) and "voiceActingBackFlaggedAt".
--   3. Talents whose skills or skillsDetailed hold a voice skill that round 3
--      archived ('تعليق صوتي', 'دبلجة') are flagged for the VOICE_ACTING_BACK
--      prompt. Round 3 remapped every VOICE_OVER talent to ACTOR without
--      recording who had it, so these skills are the only trace; that remap
--      is NOT reversed. The app shows the prompt while a flagged talent lacks
--      VOICE_OVER and has not dismissed it.
--   4. Those two skills are un-archived (stored values unchanged) and the
--      skill taxonomy revision goes up by one, so phones refetch on the next
--      ETag check.
--
-- MODELING_KIND needs no data: it is pending while a talent's categories hold
-- MODEL. Roles and saved searches keep MODEL, which now matches the whole
-- modeling family (src/shared/matching/categories-match.ts).
--
-- Idempotent and lossless: every DDL statement is guarded, a talent already
-- flagged keeps its timestamp, and the revision moves only when a skill was
-- actually un-archived, so a second run changes nothing. The data steps are
-- one DO block, so the integration spec can re-run them as one statement.

-- AlterEnum
ALTER TYPE "TalentCategory" ADD VALUE IF NOT EXISTS 'FASHION_MODEL';
ALTER TYPE "TalentCategory" ADD VALUE IF NOT EXISTS 'BEAUTY_MODEL';
ALTER TYPE "TalentCategory" ADD VALUE IF NOT EXISTS 'FITNESS_MODEL';
ALTER TYPE "TalentCategory" ADD VALUE IF NOT EXISTS 'PARTS_MODEL';

-- AlterTable
ALTER TABLE "TalentProfile" ADD COLUMN IF NOT EXISTS "dismissedPrompts" TEXT[] DEFAULT ARRAY[]::TEXT[], ADD COLUMN IF NOT EXISTS "voiceActingBackFlaggedAt" TIMESTAMP(3);

-- Data
DO $r4s3_talent_types$
DECLARE
  voice_skills CONSTANT text[] := ARRAY['تعليق صوتي', 'دبلجة'];
  talents_flagged integer := 0;
  skills_unarchived integer := 0;
BEGIN
  -- 3. Flag talents who held a retired voice skill ---------------------------
  -- skillsDetailed is jsonb [{skill, level?}]; a malformed historical value
  -- (not an array) counts as holding nothing, like the mapper's safeParse.
  WITH flagged AS (
    UPDATE "TalentProfile" t
    SET "voiceActingBackFlaggedAt" = now()
    WHERE t."voiceActingBackFlaggedAt" IS NULL
      AND (
        t."skills" && voice_skills
        OR (
          jsonb_typeof(t."skillsDetailed") = 'array'
          AND EXISTS (
            SELECT 1
            FROM jsonb_array_elements(t."skillsDetailed") AS pick
            WHERE jsonb_typeof(pick) = 'object'
              AND pick ->> 'skill' = ANY (voice_skills)
          )
        )
      )
    RETURNING 1
  )
  SELECT count(*) INTO talents_flagged FROM flagged;

  -- 4. Un-archive the voice skills and bump the revision once ----------------
  WITH restored AS (
    UPDATE "Skill"
    SET "archivedAt" = NULL, "updatedAt" = CURRENT_TIMESTAMP
    WHERE "value" = ANY (voice_skills) AND "archivedAt" IS NOT NULL
    RETURNING 1
  )
  SELECT count(*) INTO skills_unarchived FROM restored;

  IF skills_unarchived > 0 THEN
    UPDATE "SkillTaxonomyMeta"
    SET "revision" = "revision" + 1, "updatedAt" = CURRENT_TIMESTAMP
    WHERE "id" = 1;
  END IF;

  RAISE NOTICE
    'talent types → 9: % talents flagged for VOICE_ACTING_BACK, % voice skills un-archived',
    talents_flagged, skills_unarchived;
END
$r4s3_talent_types$;
