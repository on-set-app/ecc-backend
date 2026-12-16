import { LIVE_APPLICATION_STATUSES } from "@shared";

import {
  COMPLETENESS_SKILLS_MIN,
  COMPLETENESS_SKILLS_WEIGHT,
} from "../../talent/helpers/completeness";

import { IMPORT_TABLES } from "./skill-taxonomy-import-data.sql";
import { sqlLiteral } from "./sql-literal";

// =============================================================================
// Import statements, part 2: what talents, roles and approvals store. Static
// plpgsql run inside the import's DO block, after the tree is in place.
//
//   rewrites   old value → surviving value in TalentProfile.skills and
//              skillsDetailed, Role.requiredSkills and preferredSkills, and
//              the role lists of Project.approvedSnapshot. De-duplicated: the
//              first position wins. A merged pick keeps the surviving skill's
//              own level when it is on that skill's scale, else the first
//              level (by position) of a merged part that is, else none. A
//              role keeps a skill in required over preferred (AddRoleInput
//              refuses one in both). A talent whose skills drop below the
//              completeness `skills` item loses that item's weight.
//   levels     a stored level not on its skill's section scale is dropped
//              (the admin rule for a scale change or a move); picks of
//              values outside the taxonomy (legacy text) are left alone.
//   re-score   live applications of rewritten talents and roles get their
//              skill-hit sort keys recomputed (countSkillHits).
// Rows are only written when they hold something to change, so a second run
// writes nothing.
// =============================================================================

const { LEVEL: LEVEL_TABLE, REWRITE: REWRITE_TABLE } = IMPORT_TABLES;

const LIVE_STATUSES = `ARRAY[${LIVE_APPLICATION_STATUSES.map(sqlLiteral).join(", ")}]::"ApplicationStatus"[]`;

/** skillsDetailed as a jsonb array to iterate (bad data reads as empty). */
function picksOf(column: string): string {
  return `CASE WHEN jsonb_typeof(${column}) = 'array' THEN ${column} ELSE '[]'::jsonb END`;
}

/** A text[] with old values rewritten, de-duplicated, first position kept. */
function rewritten(list: string): string {
  return `ARRAY(
          SELECT d.v FROM (
            SELECT COALESCE(rw.to_value, x.v) AS v, min(x.n) AS first_n
            FROM unnest(${list}) WITH ORDINALITY AS x(v, n)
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

/** Is `level` on the scale of the taxonomy skill `skill`? */
function onScale(skill: string, level: string): string {
  return `EXISTS (
                     SELECT 1 FROM "Skill" k
                     JOIN "SkillSection" s ON s."id" = k."sectionId"
                     JOIN ${LEVEL_TABLE} l ON l.scale = s."levels"::text AND l.level = ${level}
                     WHERE k."value" = ${skill})`;
}

const PICK_IS_OBJECT = `jsonb_typeof(e.pick) = 'object' AND e.pick ->> 'skill' IS NOT NULL`;

/** Does a profile's skillsDetailed hold a pick of an old value? */
const PICKS_HOLD_OLD_VALUE = `EXISTS (
          SELECT 1 FROM jsonb_array_elements(${picksOf('t."skillsDetailed"')}) AS e(pick)
          WHERE jsonb_typeof(e.pick) = 'object' AND e.pick ->> 'skill' = ANY (rewrite_from))`;

/**
 * skillsDetailed with picks renamed and merged per skill. A merged pick's
 * level: the surviving skill's own (`own`) if on its scale, else the first
 * on-scale one by position, else none. A pick no rewrite touched keeps its
 * level as it is (step 6 judges it). Elements that are not {skill, …}
 * objects (bad data) stay where they were.
 */
const MERGED_PICKS = `(
          SELECT COALESCE(jsonb_agg(m.pick ORDER BY m.n), '[]'::jsonb)
          FROM (
            SELECT CASE WHEN p.level IS NULL THEN jsonb_build_object('skill', p.skill)
                        ELSE jsonb_build_object('skill', p.skill, 'level', p.level) END AS pick,
                   p.n
            FROM (
              SELECT q.skill,
                     min(q.n) AS n,
                     CASE WHEN bool_or(NOT q.own)
                          THEN (array_agg(q.level ORDER BY q.own DESC, q.n)
                                  FILTER (WHERE q.on_scale))[1]
                          ELSE (array_agg(q.level ORDER BY q.n)
                                  FILTER (WHERE q.level IS NOT NULL))[1] END AS level
              FROM (
                SELECT COALESCE(rw.to_value, e.pick ->> 'skill') AS skill,
                       e.n,
                       e.pick ->> 'level' AS level,
                       rw.to_value IS NULL AS own,
                       ${onScale(`COALESCE(rw.to_value, e.pick ->> 'skill')`, `e.pick ->> 'level'`)} AS on_scale
                FROM jsonb_array_elements(t."skillsDetailed") WITH ORDINALITY AS e(pick, n)
                LEFT JOIN ${REWRITE_TABLE} rw ON rw.from_value = e.pick ->> 'skill'
                WHERE ${PICK_IS_OBJECT}
              ) q
              GROUP BY q.skill
            ) p
            UNION ALL
            SELECT e.pick, e.n
            FROM jsonb_array_elements(t."skillsDetailed") WITH ORDINALITY AS e(pick, n)
            WHERE NOT (${PICK_IS_OBJECT})
          ) m)`;

const REWRITE_TALENTS = `    -- "prev" is the row as the statement found it: RETURNING reads the old
    -- skill count from it.
    WITH moved AS (
      UPDATE "TalentProfile" t
      SET "skills" = ${rewrittenColumn('t."skills"')},
          "skillsDetailed" = CASE WHEN ${PICKS_HOLD_OLD_VALUE}
                                  THEN ${MERGED_PICKS}
                                  ELSE t."skillsDetailed" END,
          "updatedAt" = CURRENT_TIMESTAMP
      FROM "TalentProfile" prev
      WHERE prev."id" = t."id"
        AND (COALESCE(t."skills", '{}') && rewrite_from
             OR ${PICKS_HOLD_OLD_VALUE})
      RETURNING t."id",
                COALESCE(cardinality(prev."skills"), 0) AS skills_before,
                COALESCE(cardinality(t."skills"), 0) AS skills_after
    )
    SELECT COALESCE(array_agg(m."id"), '{}'),
           COALESCE(array_agg(m."id") FILTER (
             WHERE m.skills_before >= ${COMPLETENESS_SKILLS_MIN}
               AND m.skills_after < ${COMPLETENESS_SKILLS_MIN}), '{}')
    INTO rewritten_talents, thinned_talents
    FROM moved m;

    -- The completeness "skills" item (talent/helpers/completeness.ts) is no
    -- longer filled: the stored score loses its weight.
    IF cardinality(thinned_talents) > 0 THEN
      UPDATE "TalentProfile" t
      SET "completeness" = GREATEST(t."completeness" - ${COMPLETENESS_SKILLS_WEIGHT}, 0)
      WHERE t."id" = ANY (thinned_talents);
    END IF;`;

const REWRITE_ROLES = `    WITH moved AS (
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
    WHERE r."id" = ANY (rewritten_roles) AND r."preferredSkills" && r."requiredSkills";`;

// Project.approvedSnapshot (project-review-diff.ts) holds each approved
// role's lists as one ", "-joined string, or null when empty.
const SNAPSHOT_LIST_KEYS = {
  required: "requiredSkills",
  preferred: "preferredSkills",
};
const SNAPSHOT_ROLES = `CASE WHEN jsonb_typeof(p."approvedSnapshot" -> 'roles') = 'object'
                              THEN p."approvedSnapshot" -> 'roles' ELSE '{}'::jsonb END`;

function snapshotList(fields: string, key: string): string {
  return `string_to_array(${fields} ->> '${key}', ', ')`;
}

function snapshotText(list: string): string {
  return `NULLIF(array_to_string(${list}, ', '), '')`;
}

/** Does an approved role hold an old value in either list? */
const SNAPSHOT_ROLE_HOLDS_OLD = `EXISTS (
            SELECT 1
            FROM unnest(${snapshotList("r.fields", SNAPSHOT_LIST_KEYS.required)}
                        || ${snapshotList("r.fields", SNAPSHOT_LIST_KEYS.preferred)}) AS v
            WHERE v = ANY (rewrite_from))`;

/** The approved role's lists, rewritten like Role's (string keys only). */
const SNAPSHOT_ROLE_LISTS = `(
            SELECT CASE WHEN jsonb_typeof(r.fields -> '${SNAPSHOT_LIST_KEYS.required}') = 'string'
                        THEN jsonb_build_object('${SNAPSHOT_LIST_KEYS.required}', ${snapshotText("q.req")})
                        ELSE '{}'::jsonb END
                || CASE WHEN jsonb_typeof(r.fields -> '${SNAPSHOT_LIST_KEYS.preferred}') = 'string'
                        THEN jsonb_build_object('${SNAPSHOT_LIST_KEYS.preferred}', ${snapshotText(`ARRAY(
                               SELECT x.v FROM unnest(q.pref) WITH ORDINALITY AS x(v, n)
                               WHERE NOT (x.v = ANY (q.req))
                               ORDER BY x.n)`)})
                        ELSE '{}'::jsonb END
            FROM (SELECT ${rewritten(snapshotList("r.fields", SNAPSHOT_LIST_KEYS.required))} AS req,
                         ${rewritten(snapshotList("r.fields", SNAPSHOT_LIST_KEYS.preferred))} AS pref) q)`;

const REWRITE_SNAPSHOTS = `    -- Approved snapshots get the same rewrite, so a re-review shows no phantom
    -- change. Project."updatedAt" stays: it orders the review queue.
    WITH fixed AS (
      UPDATE "Project" p
      SET "approvedSnapshot" = jsonb_set(p."approvedSnapshot", '{roles}', (
            SELECT jsonb_object_agg(r.role_id,
                     CASE WHEN ${SNAPSHOT_ROLE_HOLDS_OLD}
                          THEN r.fields || ${SNAPSHOT_ROLE_LISTS}
                          ELSE r.fields END)
            FROM jsonb_each(${SNAPSHOT_ROLES}) AS r(role_id, fields)))
      WHERE EXISTS (
        SELECT 1 FROM jsonb_each(${SNAPSHOT_ROLES}) AS r(role_id, fields)
        WHERE ${SNAPSHOT_ROLE_HOLDS_OLD})
      RETURNING p."id"
    )
    SELECT count(*)::integer INTO rewritten_snapshots FROM fixed;`;

const REWRITE_VALUES = `  -- 5. Value rewrites (merged skills).
  SELECT COALESCE(array_agg(from_value), '{}') INTO rewrite_from FROM ${REWRITE_TABLE};
  IF cardinality(rewrite_from) > 0 THEN
${REWRITE_TALENTS}

${REWRITE_ROLES}

${REWRITE_SNAPSHOTS}
  END IF;`;

/** A pick of a taxonomy skill whose level is not on its section's scale. */
const OFF_SCALE = `jsonb_typeof(e.pick) = 'object'
          AND e.pick ->> 'level' IS NOT NULL
          AND EXISTS (SELECT 1 FROM "Skill" k WHERE k."value" = e.pick ->> 'skill')
          AND NOT ${onScale(`e.pick ->> 'skill'`, `e.pick ->> 'level'`)}`;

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
          "preferredSkillHits" = h.preferred_hits,
          "updatedAt" = CURRENT_TIMESTAMP
      FROM hits h
      WHERE a."id" = h."id"
        AND (a."requiredSkillHits" <> h.required_hits
             OR a."preferredSkillHits" <> h.preferred_hits)
      RETURNING a."id"
    )
    SELECT count(*)::integer INTO rescored FROM rescore;
  END IF;`;

/** Variables these statements fill (declared by the DO block). */
export const PICKS_DECLARATIONS = [
  "  rewrite_from text[] := '{}';",
  "  rewritten_talents text[] := '{}';",
  "  thinned_talents text[] := '{}';",
  "  rewritten_roles text[] := '{}';",
  "  rewritten_snapshots integer := 0;",
  "  levels_cleared integer := 0;",
  "  leveled_talents integer := 0;",
  "  rescored integer := 0;",
] as const;

export const IMPORT_PICKS_SQL = [REWRITE_VALUES, CLEAR_LEVELS, RESCORE].join(
  "\n\n",
);
