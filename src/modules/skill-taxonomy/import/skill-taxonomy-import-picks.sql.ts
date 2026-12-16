import { LIVE_APPLICATION_STATUSES } from "@shared";

import { IMPORT_TABLES } from "./skill-taxonomy-import-data.sql";
import { sqlLiteral } from "./sql-literal";

// =============================================================================
// Import statements, part 2: what talents and roles store. Static plpgsql run
// inside the import's DO block, after the tree is in place.
//
//   rewrites   old value → surviving value in TalentProfile.skills and
//              skillsDetailed, Role.requiredSkills and preferredSkills.
//              De-duplicated: the first position wins, and a merged pick
//              keeps the first level any of its parts had. A role keeps a
//              skill in requiredSkills over preferredSkills (AddRoleInput
//              refuses one in both).
//   levels     a stored level not on its skill's section scale is dropped
//              (the admin rule for a scale change or a move); picks of
//              values outside the taxonomy (legacy text) are left alone.
//   re-score   live applications of rewritten talents and roles get their
//              skill-hit sort keys recomputed (countSkillHits).
// Columns are only rewritten when they hold something to change, so a second
// run writes nothing.
// =============================================================================

const { LEVEL: LEVEL_TABLE, REWRITE: REWRITE_TABLE } = IMPORT_TABLES;

const LIVE_STATUSES = `ARRAY[${LIVE_APPLICATION_STATUSES.map(sqlLiteral).join(", ")}]::"ApplicationStatus"[]`;

/** skillsDetailed as a jsonb array to iterate (bad data reads as empty). */
function picksOf(column: string): string {
  return `CASE WHEN jsonb_typeof(${column}) = 'array' THEN ${column} ELSE '[]'::jsonb END`;
}

/** A text[] with old values rewritten, de-duplicated, first position kept. */
function rewritten(column: string): string {
  return `ARRAY(
          SELECT d.v FROM (
            SELECT COALESCE(rw.to_value, x.v) AS v, min(x.n) AS first_n
            FROM unnest(${column}) WITH ORDINALITY AS x(v, n)
            LEFT JOIN ${REWRITE_TABLE} rw ON rw.from_value = x.v
            GROUP BY 1
          ) d
          ORDER BY d.first_n)`;
}

/** A text[] column, rewritten only when it holds an old value. */
function rewrittenColumn(column: string): string {
  return `CASE WHEN COALESCE(${column}, '{}') && rewrite_from
             THEN ${rewritten(column)}
             ELSE ${column} END`;
}

const PICK_IS_OBJECT = `jsonb_typeof(e.pick) = 'object' AND e.pick ->> 'skill' IS NOT NULL`;

/** Does a profile's skillsDetailed hold a pick of an old value? */
const PICKS_HOLD_OLD_VALUE = `EXISTS (
          SELECT 1 FROM jsonb_array_elements(${picksOf('t."skillsDetailed"')}) AS e(pick)
          WHERE jsonb_typeof(e.pick) = 'object' AND e.pick ->> 'skill' = ANY (rewrite_from))`;

/**
 * skillsDetailed with picks renamed and merged per skill. Elements that are
 * not {skill, …} objects (bad data) stay where they were.
 */
const MERGED_PICKS = `(
          SELECT COALESCE(jsonb_agg(m.pick ORDER BY m.n), '[]'::jsonb)
          FROM (
            SELECT CASE WHEN p.level IS NULL THEN jsonb_build_object('skill', p.skill)
                        ELSE jsonb_build_object('skill', p.skill, 'level', p.level) END AS pick,
                   p.n
            FROM (
              SELECT COALESCE(rw.to_value, e.pick ->> 'skill') AS skill,
                     min(e.n) AS n,
                     (array_agg(e.pick ->> 'level' ORDER BY e.n)
                        FILTER (WHERE e.pick ->> 'level' IS NOT NULL))[1] AS level
              FROM jsonb_array_elements(t."skillsDetailed") WITH ORDINALITY AS e(pick, n)
              LEFT JOIN ${REWRITE_TABLE} rw ON rw.from_value = e.pick ->> 'skill'
              WHERE ${PICK_IS_OBJECT}
              GROUP BY 1
            ) p
            UNION ALL
            SELECT e.pick, e.n
            FROM jsonb_array_elements(t."skillsDetailed") WITH ORDINALITY AS e(pick, n)
            WHERE NOT (${PICK_IS_OBJECT})
          ) m)`;

const REWRITE_VALUES = `  -- 5. Value rewrites (merged skills).
  SELECT COALESCE(array_agg(from_value), '{}') INTO rewrite_from FROM ${REWRITE_TABLE};
  IF cardinality(rewrite_from) > 0 THEN
    WITH moved AS (
      UPDATE "TalentProfile" t
      SET "skills" = ${rewrittenColumn('t."skills"')},
          "skillsDetailed" = CASE WHEN ${PICKS_HOLD_OLD_VALUE}
                                  THEN ${MERGED_PICKS}
                                  ELSE t."skillsDetailed" END,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE COALESCE(t."skills", '{}') && rewrite_from
         OR ${PICKS_HOLD_OLD_VALUE}
      RETURNING t."id"
    )
    SELECT COALESCE(array_agg(m."id"), '{}') INTO rewritten_talents FROM moved m;

    WITH moved AS (
      UPDATE "Role" r
      SET "requiredSkills" = ${rewrittenColumn('r."requiredSkills"')},
          "preferredSkills" = ${rewrittenColumn('r."preferredSkills"')}
      WHERE COALESCE(r."requiredSkills", '{}') && rewrite_from
         OR COALESCE(r."preferredSkills", '{}') && rewrite_from
      RETURNING r."id"
    )
    SELECT COALESCE(array_agg(m."id"), '{}') INTO rewritten_roles FROM moved m;

    UPDATE "Role" r
    SET "preferredSkills" = ARRAY(
          SELECT x.v FROM unnest(r."preferredSkills") WITH ORDINALITY AS x(v, n)
          WHERE NOT (x.v = ANY (r."requiredSkills"))
          ORDER BY x.n)
    WHERE r."id" = ANY (rewritten_roles) AND r."preferredSkills" && r."requiredSkills";
  END IF;`;

/** A pick of a taxonomy skill whose level is not on its section's scale. */
const OFF_SCALE = `jsonb_typeof(e.pick) = 'object'
          AND e.pick ->> 'level' IS NOT NULL
          AND EXISTS (SELECT 1 FROM "Skill" k WHERE k."value" = e.pick ->> 'skill')
          AND NOT EXISTS (
            SELECT 1 FROM "Skill" k
            JOIN "SkillSection" s ON s."id" = k."sectionId"
            JOIN ${LEVEL_TABLE} l ON l.scale = s."levels"::text AND l.level = e.pick ->> 'level'
            WHERE k."value" = e.pick ->> 'skill')`;

const CLEAR_LEVELS = `  -- 6. Stored levels that are not on their skill's (new) section scale.
  SELECT count(*)::integer, count(DISTINCT t."id")::integer
  INTO levels_cleared, leveled_talents
  FROM "TalentProfile" t
  CROSS JOIN LATERAL jsonb_array_elements(${picksOf('t."skillsDetailed"')}) AS e(pick)
  WHERE ${OFF_SCALE};
  IF levels_cleared > 0 THEN
    UPDATE "TalentProfile" t
    SET "skillsDetailed" = (
          SELECT jsonb_agg(CASE WHEN ${OFF_SCALE}
                                THEN e.pick - 'level' ELSE e.pick END
                           ORDER BY e.n)
          FROM jsonb_array_elements(t."skillsDetailed") WITH ORDINALITY AS e(pick, n)),
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE EXISTS (
      SELECT 1 FROM jsonb_array_elements(${picksOf('t."skillsDetailed"')}) AS e(pick)
      WHERE ${OFF_SCALE});
  END IF;`;

const RESCORE = `  -- 7. Re-score live applications of rewritten talents and roles.
  IF cardinality(rewritten_talents) + cardinality(rewritten_roles) > 0 THEN
    WITH hits AS (
      SELECT a."id",
             (SELECT count(DISTINCT s)::integer FROM unnest(r."requiredSkills") AS s
              WHERE s = ANY (t."skills")) AS required_hits,
             (SELECT count(DISTINCT s)::integer FROM unnest(r."preferredSkills") AS s
              WHERE s = ANY (t."skills")) AS preferred_hits
      FROM "Application" a
      JOIN "Role" r ON r."id" = a."roleId"
      JOIN "TalentProfile" t ON t."id" = a."talentId"
      WHERE a."status" = ANY (${LIVE_STATUSES})
        AND (a."roleId" = ANY (rewritten_roles) OR a."talentId" = ANY (rewritten_talents))
    ),
    rescore AS (
      UPDATE "Application" a
      SET "requiredSkillHits" = h.required_hits,
          "preferredSkillHits" = h.preferred_hits
      FROM hits h
      WHERE a."id" = h."id"
        AND (a."requiredSkillHits" <> h.required_hits
             OR a."preferredSkillHits" <> h.preferred_hits)
      RETURNING a."id"
    )
    SELECT count(*)::integer INTO rescored FROM rescore;
  END IF;`;

export const IMPORT_PICKS_SQL = [REWRITE_VALUES, CLEAR_LEVELS, RESCORE].join(
  "\n\n",
);
