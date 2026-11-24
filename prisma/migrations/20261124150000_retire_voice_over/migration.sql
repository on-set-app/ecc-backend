-- Production round 3 (decisions 1 and 2): voice-over leaves the product.
--
-- What changes:
--   1. TalentProfile.categories: VOICE_OVER → ACTOR (dubbing is acting).
--      Duplicates collapse and first-seen order is kept, so
--      [MODEL, VOICE_OVER, ACTOR] becomes [MODEL, ACTOR].
--   2. Role.categories the same way, and the deprecated Role.category scalar
--      VOICE_OVER → ACTOR. The scalar stays equal to categories[1]: both map
--      the same value the same way.
--   3. SavedSearch.filters: a saved role-feed query filtering on VOICE_OVER
--      now filters on ACTOR (what the feed's input boundary would coerce it
--      to anyway).
--   4. MediaAsset: every active AUDIO asset (dialect voice samples) is
--      soft-deleted. Nothing can upload AUDIO any more and nothing reads it.
--      The R2 objects are left in place; the count is logged.
--   5. TalentProfile.completeness is recomputed for every profile with the
--      round-3 weights: voice_sample (5) is gone and showreel went 5 → 10.
--      This is the same table as modules/talent/helpers/completeness.ts;
--      test/integration/voice-over-retirement-migration.spec.ts checks the
--      two agree.
--
-- VOICE_OVER and AUDIO stay in their Postgres enums (dropping an enum value
-- needs a type rebuild), exactly like the Phase 2 legacy categories. The
-- shared TS unions no longer carry them and input boundaries coerce
-- VOICE_OVER, so no new row ever stores either.
--
-- Idempotent: a second run finds no VOICE_OVER and no active AUDIO, and the
-- rescore only writes rows whose stored score differs. One DO block, so it
-- also runs as a single statement (the integration spec re-runs this file).
DO $retire_voice_over$
DECLARE
  talents_remapped integer := 0;
  roles_remapped integer := 0;
  searches_remapped integer := 0;
  audio_retired integer := 0;
  audio_talents integer := 0;
  rescored integer := 0;
BEGIN
  -- 1. Talent categories -------------------------------------------------------
  WITH remapped AS (
    UPDATE "TalentProfile" t
    SET "categories" = ARRAY(
      SELECT s.c
      FROM (
        SELECT
          CASE WHEN x.v = 'VOICE_OVER' THEN 'ACTOR'::"TalentCategory" ELSE x.v END AS c,
          x.n
        FROM unnest(t."categories") WITH ORDINALITY AS x(v, n)
      ) s
      GROUP BY s.c
      ORDER BY min(s.n)
    )
    WHERE 'VOICE_OVER' = ANY (t."categories")
    RETURNING 1
  )
  SELECT count(*) INTO talents_remapped FROM remapped;

  -- 2. Role categories + the deprecated scalar ----------------------------------
  WITH remapped AS (
    UPDATE "Role" r
    SET
      "categories" = ARRAY(
        SELECT s.c
        FROM (
          SELECT
            CASE WHEN x.v = 'VOICE_OVER' THEN 'ACTOR'::"TalentCategory" ELSE x.v END AS c,
            x.n
          FROM unnest(r."categories") WITH ORDINALITY AS x(v, n)
        ) s
        GROUP BY s.c
        ORDER BY min(s.n)
      ),
      "category" = CASE
        WHEN r."category" = 'VOICE_OVER' THEN 'ACTOR'::"TalentCategory"
        ELSE r."category"
      END
    WHERE 'VOICE_OVER' = ANY (r."categories") OR r."category" = 'VOICE_OVER'
    RETURNING 1
  )
  SELECT count(*) INTO roles_remapped FROM remapped;

  -- 3. Saved role-feed searches -----------------------------------------------
  WITH remapped AS (
    UPDATE "SavedSearch"
    SET "filters" = jsonb_set("filters", '{category}', '"ACTOR"'::jsonb)
    WHERE "filters" ->> 'category' = 'VOICE_OVER'
    RETURNING 1
  )
  SELECT count(*) INTO searches_remapped FROM remapped;

  -- 4. Voice samples ------------------------------------------------------------
  WITH retired AS (
    UPDATE "MediaAsset"
    SET "deletedAt" = now()
    WHERE "kind" = 'AUDIO' AND "deletedAt" IS NULL
    RETURNING "talentId"
  )
  SELECT count(*), count(DISTINCT "talentId")
  INTO audio_retired, audio_talents
  FROM retired;

  -- 5. Completeness with the round-3 weights ----------------------------------
  -- Weights sum to 100, so the score is the sum of the filled items. A field
  -- "trimmed" here strips [[:space:]] at both ends, like String.trim().
  WITH media AS (
    SELECT
      m."talentId",
      bool_or(m."kind" = 'IMAGE' AND m."shotType" = 'HEADSHOT') AS headshot,
      bool_or(m."kind" = 'IMAGE' AND m."shotType" = 'FULL_BODY') AS full_body,
      bool_or(m."kind" = 'IMAGE' AND m."shotType" = 'PROFILE') AS profile_shot,
      bool_or(m."kind" = 'IMAGE' AND m."shotType" = 'THREE_QUARTER') AS three_quarter,
      bool_or(m."kind" = 'IMAGE' AND m."shotType" = 'DIGITALS') AS digitals,
      bool_or(m."kind" = 'VIDEO' AND m."isShowreel") AS showreel,
      bool_or(m."kind" = 'IMAGE' AND m."isPrimary") AS primary_photo
    FROM "MediaAsset" m
    WHERE m."deletedAt" IS NULL
    GROUP BY m."talentId"
  ),
  scored AS (
    SELECT
      t."id",
      (
        CASE WHEN char_length(regexp_replace(t."displayName", '^[[:space:]]+|[[:space:]]+$', '', 'g')) >= 2 THEN 5 ELSE 0 END
        + CASE WHEN char_length(regexp_replace(COALESCE(t."bio", ''), '^[[:space:]]+|[[:space:]]+$', '', 'g')) > 0 THEN 10 ELSE 0 END
        + CASE WHEN cardinality(t."categories") > 0 THEN 5 ELSE 0 END
        + CASE WHEN cardinality(t."skills") >= 3 THEN 10 ELSE 0 END
        + CASE WHEN cardinality(t."languages") > 0 THEN 5 ELSE 0 END
        + CASE WHEN t."heightCm" > 0 THEN 5 ELSE 0 END
        + CASE WHEN COALESCE(m.headshot, false) THEN 10 ELSE 0 END
        + CASE WHEN COALESCE(m.full_body, false) THEN 5 ELSE 0 END
        + CASE WHEN COALESCE(m.profile_shot, false) THEN 5 ELSE 0 END
        + CASE WHEN COALESCE(m.three_quarter, false) THEN 5 ELSE 0 END
        + CASE WHEN COALESCE(m.digitals, false) THEN 5 ELSE 0 END
        + CASE WHEN COALESCE(m.showreel, false) THEN 10 ELSE 0 END
        + CASE WHEN COALESCE(m.primary_photo, false) THEN 5 ELSE 0 END
        + CASE
            WHEN jsonb_typeof(t."socialLinks") = 'array'
              AND jsonb_array_length(t."socialLinks") > 0 THEN 5
            ELSE 0
          END
        + CASE
            WHEN num_nonnulls(
              t."skinTone", t."clothingSize", t."shoeSizeEu", t."hairColor",
              t."hairTexture", t."hairLength", t."eyeColor", t."travelReadiness",
              t."eyewear", t."bloodType", t."maritalStatus", t."educationLevel",
              t."allergies", t."scars", t."hasTattoo", t."hasBraces",
              t."isUnionMember", t."hasPassport"
            ) >= 8 THEN 10
            ELSE 0
          END
      ) AS score
    FROM "TalentProfile" t
    LEFT JOIN media m ON m."talentId" = t."id"
  ),
  rescore AS (
    UPDATE "TalentProfile" t
    SET "completeness" = s.score
    FROM scored s
    WHERE t."id" = s."id" AND t."completeness" <> s.score
    RETURNING 1
  )
  SELECT count(*) INTO rescored FROM rescore;

  RAISE NOTICE
    'voice-over retired: % talents and % roles VOICE_OVER → ACTOR, % saved searches re-pointed, % AUDIO assets soft-deleted across % talents (R2 objects kept), % profiles rescored',
    talents_remapped, roles_remapped, searches_remapped, audio_retired,
    audio_talents, rescored;
END
$retire_voice_over$;
