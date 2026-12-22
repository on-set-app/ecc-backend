import { createHash } from "node:crypto";

import { skillLevelsAccepted, SkillLevelScaleValues } from "@shared";

import type { SkillTaxonomyImport } from "./skill-taxonomy-import.schema";
import { sqlInsertRows, type SqlScalar } from "./sql-literal";

// =============================================================================
// The content file as rows of session temp tables, which the import
// statements (skill-taxonomy-import-tree.sql.ts / -picks.sql.ts) read. One
// row per line, so the generated migration reviews like the file.
// =============================================================================

/** Same prefix the seed uses (skg_<slug>): a new group's id. */
export const IMPORTED_GROUP_ID_PREFIX = "skg_";
/** A new skill's id: sk_ + a hash of its value (stable across runs). */
export const IMPORTED_SKILL_ID_PREFIX = "sk_";
const SKILL_ID_HASH_LENGTH = 24;

export const IMPORT_TABLES = {
  GROUP: "skill_import_group",
  SECTION: "skill_import_section",
  SKILL: "skill_import_skill",
  REWRITE: "skill_import_rewrite",
  LEVEL: "skill_import_level",
} as const satisfies Record<string, string>;

const INDENT = "  ";

/** Id for a group the database does not have yet (an existing one keeps its id). */
export function importedGroupId(slug: string): string {
  return `${IMPORTED_GROUP_ID_PREFIX}${slug}`;
}

/** Id for a skill the database does not have yet (an existing one keeps its id). */
export function importedSkillId(value: string): string {
  const hash = createHash("sha256").update(value, "utf8").digest("hex");
  return `${IMPORTED_SKILL_ID_PREFIX}${hash.slice(0, SKILL_ID_HASH_LENGTH)}`;
}

const TABLE_DDL = `${INDENT}CREATE TEMP TABLE ${IMPORT_TABLES.GROUP} (
    id text NOT NULL, slug text PRIMARY KEY, icon text NOT NULL,
    name_ar text NOT NULL, name_en text NOT NULL, audience text NOT NULL,
    pos integer NOT NULL, archived boolean NOT NULL
  );
  CREATE TEMP TABLE ${IMPORT_TABLES.SECTION} (
    id text PRIMARY KEY, group_slug text NOT NULL,
    title_ar text, title_en text, levels text, pos integer NOT NULL
  );
  CREATE TEMP TABLE ${IMPORT_TABLES.SKILL} (
    skill_value text PRIMARY KEY, id text NOT NULL, section_id text NOT NULL,
    label_ar text NOT NULL, label_en text NOT NULL, pos integer NOT NULL,
    warn boolean NOT NULL, hide_for_kids boolean NOT NULL, archived boolean NOT NULL
  );
  CREATE TEMP TABLE ${IMPORT_TABLES.REWRITE} (
    from_value text PRIMARY KEY, to_value text NOT NULL
  );
  CREATE TEMP TABLE ${IMPORT_TABLES.LEVEL} (
    scale text NOT NULL, level text NOT NULL, PRIMARY KEY (scale, level)
  );`;

/**
 * Drops the temp tables at the end of the block, so a session that runs the
 * import twice (the integration test) starts clean. A failed run needs no
 * clean-up: its CREATEs roll back with everything else.
 */
export const DROP_IMPORT_TABLES_SQL = `${INDENT}DROP TABLE IF EXISTS ${Object.values(
  IMPORT_TABLES,
)
  .map((table) => `pg_temp.${table}`)
  .join(", ")};`;

function groupRows(content: SkillTaxonomyImport): SqlScalar[][] {
  return content.groups.map((group, position) => [
    importedGroupId(group.slug),
    group.slug,
    group.icon,
    group.name.ar,
    group.name.en,
    group.audience,
    position,
    group.archived,
  ]);
}

function sectionRows(content: SkillTaxonomyImport): SqlScalar[][] {
  return content.groups.flatMap((group) =>
    group.sections.map((section, position) => [
      section.id,
      group.slug,
      section.title?.ar ?? null,
      section.title?.en ?? null,
      section.levels,
      position,
    ]),
  );
}

function skillRows(content: SkillTaxonomyImport): SqlScalar[][] {
  return content.groups.flatMap((group) =>
    group.sections.flatMap((section) =>
      section.skills.map((skill, position) => [
        skill.value,
        importedSkillId(skill.value),
        section.id,
        skill.label.ar,
        skill.label.en,
        position,
        skill.warn,
        skill.hideForKids,
        skill.archived,
      ]),
    ),
  );
}

/** Every stored level each scale allows (UX phase B3a: legacy ones too). */
function levelRows(): SqlScalar[][] {
  return SkillLevelScaleValues.flatMap((scale) =>
    skillLevelsAccepted(scale).map((level) => [scale, level]),
  );
}

/** CREATE the temp tables and INSERT the file's rows. */
export function importDataSql(content: SkillTaxonomyImport): string {
  const inserts = [
    sqlInsertRows(
      IMPORT_TABLES.GROUP,
      [
        "id",
        "slug",
        "icon",
        "name_ar",
        "name_en",
        "audience",
        "pos",
        "archived",
      ],
      groupRows(content),
      INDENT,
    ),
    sqlInsertRows(
      IMPORT_TABLES.SECTION,
      ["id", "group_slug", "title_ar", "title_en", "levels", "pos"],
      sectionRows(content),
      INDENT,
    ),
    sqlInsertRows(
      IMPORT_TABLES.SKILL,
      [
        "skill_value",
        "id",
        "section_id",
        "label_ar",
        "label_en",
        "pos",
        "warn",
        "hide_for_kids",
        "archived",
      ],
      skillRows(content),
      INDENT,
    ),
    sqlInsertRows(
      IMPORT_TABLES.REWRITE,
      ["from_value", "to_value"],
      content.rewrites.map((rewrite) => [rewrite.from, rewrite.to]),
      INDENT,
    ),
    sqlInsertRows(IMPORT_TABLES.LEVEL, ["scale", "level"], levelRows(), INDENT),
  ].filter((statement) => statement.length > 0);
  return [TABLE_DDL, ...inserts].join("\n\n");
}
