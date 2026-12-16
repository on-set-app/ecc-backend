import {
  ProjectTypeValues,
  type ProjectType,
  type ProjectTypeTaxonomyView,
} from "@shared";

import {
  buildLegacyProjectTypeKeySql,
  PROJECT_TYPE_BASE_MIGRATION,
} from "../seed/project-type-migration-sql";

import type { ProjectTypeImport } from "./project-type-import.schema";
import {
  BUMP_SQL,
  CAPTURE_OLD_MAP_SQL,
  CREATE_IMPORT_TABLES_SQL,
  DROP_IMPORT_TABLES_SQL,
  IMPORT_COUNTERS,
  IMPORT_TABLES,
  LOCKS_SQL,
  PROJECTS_SQL,
  TREE_SQL,
} from "./project-type-import-steps.sql";

// =============================================================================
// Generator for a project type content import (round 4 set 3).
//   prisma/project-type-imports/<migration>.json      (the content file)
//     → prisma/migrations/<migration>/migration.sql   (this output)
// via `pnpm data:project-type-import-sql`. Workflow and review checklist:
// docs/round-4/PROJECT-TYPE-IMPORT.md.
//
// One DO block: the migrate job runs it as one statement in one
// transaction, and a second run changes nothing and bumps nothing.
// =============================================================================

export const PROJECT_TYPE_IMPORTS_DIR = "prisma/project-type-imports";
export const PROJECT_TYPE_IMPORT_EXTENSION = ".json";
/** A Prisma migration folder name: timestamp, underscore, snake_case. */
const MIGRATION_NAME = /^\d{14}_[a-z0-9_]+$/;
const DOLLAR_TAG = "$project_type_import$";
/** Ids of nodes the database doesn't have yet (the seed's convention). */
export const IMPORTED_GROUP_ID_PREFIX = "ptg_";
export const IMPORTED_TYPE_ID_PREFIX = "pt_";

export function projectTypeImportFile(migration: string): string {
  return `${PROJECT_TYPE_IMPORTS_DIR}/${migration}${PROJECT_TYPE_IMPORT_EXTENSION}`;
}

export function projectTypeImportMigrationFile(migration: string): string {
  return `prisma/migrations/${migration}/migration.sql`;
}

export function importedGroupId(slug: string): string {
  return `${IMPORTED_GROUP_ID_PREFIX}${slug}`;
}

export function importedTypeId(key: string): string {
  return `${IMPORTED_TYPE_ID_PREFIX}${key.toLowerCase()}`;
}

/**
 * The file as a ProjectTypeTaxonomyView (revision 0, the import's ids): what
 * the shared PROJECT_TYPE_TAXONOMY_SEED must equal once this import is the
 * latest, so the bundled copy and the database agree.
 */
export function projectTypeSeedFromImport(
  content: ProjectTypeImport,
): ProjectTypeTaxonomyView {
  return {
    revision: 0,
    groups: content.groups.map((group) => ({
      id: importedGroupId(group.slug),
      slug: group.slug,
      name: group.name,
      archived: group.archived,
      types: group.types.map((type) => ({
        id: importedTypeId(type.key),
        key: type.key,
        label: type.label,
        archived: type.archived,
        legacyType: type.legacyType,
      })),
    })),
  };
}

// --- SQL literals (standard_conforming_strings: only ' needs escaping) -----

type Scalar = string | number | boolean;

function literal(value: Scalar): string {
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  return String(value);
}

function insertRows(
  table: string,
  columns: string[],
  rows: Scalar[][],
): string {
  if (rows.length === 0) return "";
  const values = rows
    .map((row) => `    (${row.map(literal).join(", ")})`)
    .join(",\n");
  return `  INSERT INTO ${table} (${columns.join(", ")}) VALUES\n${values};`;
}

function dataSql(content: ProjectTypeImport): string {
  const groups = content.groups.map((group, pos) => [
    importedGroupId(group.slug),
    group.slug,
    group.name.ar,
    group.name.en,
    pos,
    group.archived,
  ]);
  const types = content.groups.flatMap((group) =>
    group.types.map((type, pos) => [
      type.key,
      importedTypeId(type.key),
      group.slug,
      type.label.ar,
      type.label.en,
      type.legacyType,
      pos,
      type.archived,
    ]),
  );
  const map = ProjectTypeValues.map((legacy) => [
    legacy,
    content.legacyMap[legacy],
  ]);
  return [
    CREATE_IMPORT_TABLES_SQL,
    insertRows(
      IMPORT_TABLES.GROUP,
      ["id", "slug", "name_ar", "name_en", "pos", "archived"],
      groups,
    ),
    insertRows(
      IMPORT_TABLES.TYPE,
      [
        "key",
        "id",
        "group_slug",
        "label_ar",
        "label_en",
        "legacy",
        "pos",
        "archived",
      ],
      types,
    ),
    insertRows(IMPORT_TABLES.MAP, ["legacy", "new_key"], map),
  ].join("\n");
}

/** The map function, replaced only when the map changed. */
function replaceMapSql(map: Readonly<Record<ProjectType, string>>): string {
  const create = buildLegacyProjectTypeKeySql(map)
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
  return `  -- The map the sync trigger and set-2 writes use from now on.
  IF map_changes > 0 THEN
${create}
  END IF;`;
}

// --- Summary (header comment and generator output) ------------------------

export interface ProjectTypeImportSummary {
  groups: number;
  archivedGroups: number;
  types: number;
  /** Archived themselves or in an archived group. */
  archivedTypes: number;
}

export function summarizeProjectTypeImport(
  content: ProjectTypeImport,
): ProjectTypeImportSummary {
  const types = content.groups.flatMap((group) =>
    group.types.map((type) => type.archived || group.archived),
  );
  return {
    groups: content.groups.length,
    archivedGroups: content.groups.filter((group) => group.archived).length,
    types: types.length,
    archivedTypes: types.filter(Boolean).length,
  };
}

export function describeProjectTypeImport(
  content: ProjectTypeImport,
): string[] {
  const s = summarizeProjectTypeImport(content);
  return [
    `groups ${s.groups} (${s.archivedGroups} archived): ${content.groups.map((g) => g.slug).join(", ")}`,
    `types ${s.types} (${s.archivedTypes} archived)`,
    "old value → key (LEGACY_PROJECT_TYPE_MAP):",
    ...ProjectTypeValues.map(
      (legacy) => `  ${legacy} → ${content.legacyMap[legacy]}`,
    ),
  ];
}

function header(content: ProjectTypeImport, migration: string): string {
  const summary = describeProjectTypeImport(content)
    .map((line) => `--   ${line}`)
    .join("\n");
  return `-- GENERATED by scripts/generate-project-type-import-sql.ts from
--   ${projectTypeImportFile(migration)}
-- Do not edit by hand: change the content file and run
-- \`pnpm data:project-type-import-sql\` (only before this migration ships).
-- Workflow: docs/round-4/PROJECT-TYPE-IMPORT.md.
--
-- Project type content import (round 4 set 3). The file is the whole list:
${summary}
--
-- In one transaction (one DO block):
--   1-2. upsert groups by slug and types by key (labels, legacyType, group,
--        order, archived); archive (never delete) what the file leaves out;
--   3.   old values whose key changed: their projects move to the new key,
--        approved snapshots and saved searches follow; the map is replaced;
--   4.   projects of a key whose legacyType changed get it as \`type\`;
--   5.   bump ProjectTypeTaxonomyMeta.revision once, if the list changed.
-- Re-runnable: a second run changes nothing. Counts go to the log (NOTICE).
-- Projects per old value before and after (read-only):
--   SELECT "type", "typeKey", count(*) FROM "Project" GROUP BY 1, 2 ORDER BY 1;`;
}

function notice(migration: string): string {
  return `  RAISE NOTICE
    'project type import ${migration}: groups % upserted, % left out (archived); types % upserted, % left out (archived); % old values remapped; projects % re-keyed, % retyped; % snapshots and % saved searches rewritten; revision bumped: %',
    groups_upserted, groups_left_out, types_upserted, types_left_out, map_changes,
    projects_rekeyed, projects_retyped, snapshots_rewritten, searches_rewritten,
    revision_bumped;`;
}

/** The whole migration file for one content file. */
export function buildProjectTypeImportSql(
  content: ProjectTypeImport,
  migration: string,
): string {
  if (!MIGRATION_NAME.test(migration)) {
    throw new Error(
      `${migration} is not a migration folder name (<14-digit timestamp>_<snake_case>)`,
    );
  }
  if (migration <= PROJECT_TYPE_BASE_MIGRATION) {
    throw new Error(
      `${migration} must sort after ${PROJECT_TYPE_BASE_MIGRATION} (the tables it fills)`,
    );
  }
  const body = [
    LOCKS_SQL,
    dataSql(content),
    CAPTURE_OLD_MAP_SQL,
    TREE_SQL,
    PROJECTS_SQL,
    replaceMapSql(content.legacyMap),
    BUMP_SQL,
    DROP_IMPORT_TABLES_SQL,
    notice(migration),
  ].join("\n\n");
  if (body.includes(DOLLAR_TAG)) {
    throw new Error(`the content may not contain ${DOLLAR_TAG}`);
  }
  const declarations = [
    ...IMPORT_COUNTERS.map((name) => `  ${name} integer := 0;`),
    "  revision_bumped boolean := false;",
  ].join("\n");
  return `${header(content, migration)}
DO ${DOLLAR_TAG}
DECLARE
${declarations}
BEGIN
${body}
END
${DOLLAR_TAG};
`;
}
