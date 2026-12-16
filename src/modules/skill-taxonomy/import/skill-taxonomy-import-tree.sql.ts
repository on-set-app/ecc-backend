import { IMPORT_TABLES } from "./skill-taxonomy-import-data.sql";

// =============================================================================
// Import statements, part 1: the taxonomy tree. Static plpgsql run inside
// the import's DO block (skill-taxonomy-import-sql.ts declares the
// counters). Every write is guarded by "only if something differs", so a
// second run touches no row and the counters say whether the tree changed.
//
//   groups    upsert by slug;  left out → archived, ordered after the file's
//   sections  upsert by id;    left out → deleted once empty, else ordered
//                              after the file's sections of their group
//   skills    upsert by value; left out → archived (never deleted), ordered
//                              after the file's skills of their section
// New nodes get the ids the generator computed; existing ones keep theirs.
// =============================================================================

const { GROUP, SECTION, SKILL } = IMPORT_TABLES;

/** archivedAt for an upsert: keep the original stamp, clear it on restore. */
function archivedAtOnConflict(alias: string): string {
  return `CASE WHEN EXCLUDED."archivedAt" IS NULL THEN NULL
                        ELSE COALESCE(${alias}."archivedAt", EXCLUDED."archivedAt") END`;
}

const UPSERT_GROUPS = `  -- 1. Groups, by slug.
  INSERT INTO "SkillGroup" AS g
    ("id", "slug", "icon", "nameAr", "nameEn", "audience", "position", "archivedAt", "updatedAt")
  SELECT i.id, i.slug, i.icon, i.name_ar, i.name_en, i.audience::"SkillGroupAudience",
         i.pos, CASE WHEN i.archived THEN CURRENT_TIMESTAMP END, CURRENT_TIMESTAMP
  FROM ${GROUP} i
  ON CONFLICT ("slug") DO UPDATE SET
    "icon" = EXCLUDED."icon",
    "nameAr" = EXCLUDED."nameAr",
    "nameEn" = EXCLUDED."nameEn",
    "audience" = EXCLUDED."audience",
    "position" = EXCLUDED."position",
    "archivedAt" = ${archivedAtOnConflict("g")},
    "updatedAt" = CURRENT_TIMESTAMP
  WHERE (g."icon", g."nameAr", g."nameEn", g."audience", g."position", g."archivedAt" IS NULL)
        IS DISTINCT FROM
        (EXCLUDED."icon", EXCLUDED."nameAr", EXCLUDED."nameEn", EXCLUDED."audience",
         EXCLUDED."position", EXCLUDED."archivedAt" IS NULL);
  GET DIAGNOSTICS groups_upserted = ROW_COUNT;

  WITH left_out AS (
    SELECT g."id",
           (SELECT count(*) FROM ${GROUP})::integer
             + (row_number() OVER (ORDER BY g."position", g."id"))::integer - 1 AS pos
    FROM "SkillGroup" g
    WHERE NOT EXISTS (SELECT 1 FROM ${GROUP} i WHERE i.slug = g."slug")
  )
  UPDATE "SkillGroup" g
  SET "archivedAt" = COALESCE(g."archivedAt", CURRENT_TIMESTAMP),
      "position" = l.pos,
      "updatedAt" = CURRENT_TIMESTAMP
  FROM left_out l
  WHERE g."id" = l."id" AND (g."archivedAt" IS NULL OR g."position" <> l.pos);
  GET DIAGNOSTICS groups_left_out = ROW_COUNT;`;

const UPSERT_SECTIONS = `  -- 2. Sections, by id (moved to the group the file puts them in).
  INSERT INTO "SkillSection" AS s
    ("id", "groupId", "titleAr", "titleEn", "levels", "position", "updatedAt")
  SELECT i.id, g."id", i.title_ar, i.title_en, i.levels::"SkillLevelScale", i.pos,
         CURRENT_TIMESTAMP
  FROM ${SECTION} i
  JOIN "SkillGroup" g ON g."slug" = i.group_slug
  ON CONFLICT ("id") DO UPDATE SET
    "groupId" = EXCLUDED."groupId",
    "titleAr" = EXCLUDED."titleAr",
    "titleEn" = EXCLUDED."titleEn",
    "levels" = EXCLUDED."levels",
    "position" = EXCLUDED."position",
    "updatedAt" = CURRENT_TIMESTAMP
  WHERE (s."groupId", s."titleAr", s."titleEn", s."levels", s."position")
        IS DISTINCT FROM
        (EXCLUDED."groupId", EXCLUDED."titleAr", EXCLUDED."titleEn", EXCLUDED."levels",
         EXCLUDED."position");
  GET DIAGNOSTICS sections_upserted = ROW_COUNT;`;

const UPSERT_SKILLS = `  -- 3. Skills, by value (moved to the section the file puts them in).
  INSERT INTO "Skill" AS k
    ("id", "value", "labelAr", "labelEn", "sectionId", "position", "warn", "hideForKids",
     "archivedAt", "updatedAt")
  SELECT i.id, i.skill_value, i.label_ar, i.label_en, i.section_id, i.pos, i.warn,
         i.hide_for_kids, CASE WHEN i.archived THEN CURRENT_TIMESTAMP END, CURRENT_TIMESTAMP
  FROM ${SKILL} i
  ON CONFLICT ("value") DO UPDATE SET
    "labelAr" = EXCLUDED."labelAr",
    "labelEn" = EXCLUDED."labelEn",
    "sectionId" = EXCLUDED."sectionId",
    "position" = EXCLUDED."position",
    "warn" = EXCLUDED."warn",
    "hideForKids" = EXCLUDED."hideForKids",
    "archivedAt" = ${archivedAtOnConflict("k")},
    "updatedAt" = CURRENT_TIMESTAMP
  WHERE (k."labelAr", k."labelEn", k."sectionId", k."position", k."warn", k."hideForKids",
         k."archivedAt" IS NULL)
        IS DISTINCT FROM
        (EXCLUDED."labelAr", EXCLUDED."labelEn", EXCLUDED."sectionId", EXCLUDED."position",
         EXCLUDED."warn", EXCLUDED."hideForKids", EXCLUDED."archivedAt" IS NULL);
  GET DIAGNOSTICS skills_upserted = ROW_COUNT;

  -- Left out: archived where they are (stored picks keep their label).
  WITH left_out AS (
    SELECT k."id",
           (SELECT count(*) FROM ${SKILL} i WHERE i.section_id = k."sectionId")::integer
             + (row_number() OVER (PARTITION BY k."sectionId" ORDER BY k."position", k."id"))::integer
             - 1 AS pos
    FROM "Skill" k
    WHERE NOT EXISTS (SELECT 1 FROM ${SKILL} i WHERE i.skill_value = k."value")
  )
  UPDATE "Skill" k
  SET "archivedAt" = COALESCE(k."archivedAt", CURRENT_TIMESTAMP),
      "position" = l.pos,
      "updatedAt" = CURRENT_TIMESTAMP
  FROM left_out l
  WHERE k."id" = l."id" AND (k."archivedAt" IS NULL OR k."position" <> l.pos);
  GET DIAGNOSTICS skills_left_out = ROW_COUNT;`;

const TIDY_SECTIONS = `  -- 4. Sections the file leaves out: gone once empty (no stored row points
  -- at a section), otherwise kept for their archived skills, after the
  -- file's sections of their group.
  DELETE FROM "SkillSection" s
  WHERE NOT EXISTS (SELECT 1 FROM ${SECTION} i WHERE i.id = s."id")
    AND NOT EXISTS (SELECT 1 FROM "Skill" k WHERE k."sectionId" = s."id");
  GET DIAGNOSTICS sections_deleted = ROW_COUNT;

  WITH left_out AS (
    SELECT s."id",
           (SELECT count(*) FROM ${SECTION} i
              JOIN "SkillGroup" g ON g."slug" = i.group_slug
            WHERE g."id" = s."groupId")::integer
             + (row_number() OVER (PARTITION BY s."groupId" ORDER BY s."position", s."id"))::integer
             - 1 AS pos
    FROM "SkillSection" s
    WHERE NOT EXISTS (SELECT 1 FROM ${SECTION} i WHERE i.id = s."id")
  )
  UPDATE "SkillSection" s
  SET "position" = l.pos, "updatedAt" = CURRENT_TIMESTAMP
  FROM left_out l
  WHERE s."id" = l."id" AND s."position" <> l.pos;
  GET DIAGNOSTICS sections_left_out = ROW_COUNT;

  tree_rows := groups_upserted + groups_left_out + sections_upserted + skills_upserted
             + skills_left_out + sections_deleted + sections_left_out;`;

/** Counters these statements fill (declared by the DO block). */
export const TREE_COUNTERS = [
  "groups_upserted",
  "groups_left_out",
  "sections_upserted",
  "skills_upserted",
  "skills_left_out",
  "sections_deleted",
  "sections_left_out",
  "tree_rows",
] as const;

export const IMPORT_TREE_SQL = [
  UPSERT_GROUPS,
  UPSERT_SECTIONS,
  UPSERT_SKILLS,
  TIDY_SECTIONS,
].join("\n\n");
