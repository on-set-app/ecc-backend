import { PROJECT_TYPE_TAXONOMY_META_ID } from "../seed/project-type-migration-sql";

// =============================================================================
// The statements of a project type content import, run inside its DO block
// (project-type-import-sql.ts declares the counters and loads the temp
// tables). Every write is guarded by "only if something differs", so a
// second run touches no row and bumps nothing.
//
//   groups  upsert by slug; left out → archived, ordered after the file's
//   types   upsert by key;  left out → archived where they are, ordered after
//                           the file's types of their group
//   map     old values whose key changed: projects (and their approved
//           snapshots, and saved searches naming the old key) move to the new
//           key; `type` follows the key's legacyType everywhere.
// =============================================================================

export const IMPORT_TABLES = {
  GROUP: "project_type_import_group",
  TYPE: "project_type_import_type",
  MAP: "project_type_import_map",
  OLD_MAP: "project_type_import_old_map",
} as const satisfies Record<string, string>;

const { GROUP, TYPE, MAP, OLD_MAP } = IMPORT_TABLES;

export const CREATE_IMPORT_TABLES_SQL = `  CREATE TEMP TABLE ${GROUP} (
    id text NOT NULL, slug text PRIMARY KEY, name_ar text NOT NULL,
    name_en text NOT NULL, pos integer NOT NULL, archived boolean NOT NULL
  );
  CREATE TEMP TABLE ${TYPE} (
    key text PRIMARY KEY, id text NOT NULL, group_slug text NOT NULL,
    label_ar text NOT NULL, label_en text NOT NULL, legacy "ProjectType" NOT NULL,
    pos integer NOT NULL, archived boolean NOT NULL
  );
  CREATE TEMP TABLE ${MAP} (legacy "ProjectType" PRIMARY KEY, new_key text NOT NULL);
  CREATE TEMP TABLE ${OLD_MAP} (legacy "ProjectType" PRIMARY KEY, old_key text);`;

/** So a session that runs the import twice (the tests) starts clean. */
export const DROP_IMPORT_TABLES_SQL = `  DROP TABLE IF EXISTS ${Object.values(
  IMPORT_TABLES,
)
  .map((table) => `pg_temp.${table}`)
  .join(", ")};`;

export const LOCKS_SQL = `  -- Admin writes take the revision row first; so does the import. Then the
  -- project table, before any entry: a producer's write holds its row and
  -- then waits on the entry (the sync trigger's FOR SHARE), so taking the
  -- table first queues writers behind the import instead of deadlocking.
  PERFORM 1 FROM "ProjectTypeTaxonomyMeta" WHERE "id" = ${PROJECT_TYPE_TAXONOMY_META_ID} FOR UPDATE;
  LOCK TABLE "Project" IN SHARE ROW EXCLUSIVE MODE;`;

export const CAPTURE_OLD_MAP_SQL = `  -- The map the database uses now, before this import replaces it.
  INSERT INTO ${OLD_MAP} (legacy, old_key)
  SELECT v, "project_type_legacy_key"(v)
  FROM unnest(enum_range(NULL::"ProjectType")) AS v;
  SELECT count(*)::integer INTO map_changes
  FROM ${MAP} m JOIN ${OLD_MAP} o ON o.legacy = m.legacy
  WHERE o.old_key IS DISTINCT FROM m.new_key;`;

/** archivedAt on conflict: keep the first stamp, clear it on restore. */
function archivedAtOnConflict(alias: string): string {
  return `CASE WHEN EXCLUDED."archivedAt" IS NULL THEN NULL
                        ELSE COALESCE(${alias}."archivedAt", EXCLUDED."archivedAt") END`;
}

const GROUPS_SQL = `  -- 1. Groups, by slug.
  INSERT INTO "ProjectTypeGroup" AS g
    ("id", "slug", "nameAr", "nameEn", "position", "archivedAt", "updatedAt")
  SELECT i.id, i.slug, i.name_ar, i.name_en, i.pos,
         CASE WHEN i.archived THEN CURRENT_TIMESTAMP END, CURRENT_TIMESTAMP
  FROM ${GROUP} i
  ON CONFLICT ("slug") DO UPDATE SET
    "nameAr" = EXCLUDED."nameAr",
    "nameEn" = EXCLUDED."nameEn",
    "position" = EXCLUDED."position",
    "archivedAt" = ${archivedAtOnConflict("g")},
    "updatedAt" = CURRENT_TIMESTAMP
  WHERE (g."nameAr", g."nameEn", g."position", g."archivedAt" IS NULL)
        IS DISTINCT FROM
        (EXCLUDED."nameAr", EXCLUDED."nameEn", EXCLUDED."position",
         EXCLUDED."archivedAt" IS NULL);
  GET DIAGNOSTICS groups_upserted = ROW_COUNT;

  WITH left_out AS (
    SELECT g."id",
           (SELECT count(*) FROM ${GROUP})::integer
             + (row_number() OVER (ORDER BY g."position", g."id"))::integer - 1 AS pos
    FROM "ProjectTypeGroup" g
    WHERE NOT EXISTS (SELECT 1 FROM ${GROUP} i WHERE i.slug = g."slug")
  )
  UPDATE "ProjectTypeGroup" g
  SET "archivedAt" = COALESCE(g."archivedAt", CURRENT_TIMESTAMP),
      "position" = l.pos,
      "updatedAt" = CURRENT_TIMESTAMP
  FROM left_out l
  WHERE g."id" = l."id" AND (g."archivedAt" IS NULL OR g."position" <> l.pos);
  GET DIAGNOSTICS groups_left_out = ROW_COUNT;`;

const TYPES_SQL = `  -- 2. Types, by key (moved to the group the file puts them in).
  INSERT INTO "ProjectTypeEntry" AS e
    ("id", "key", "labelAr", "labelEn", "legacyType", "groupId", "position",
     "archivedAt", "updatedAt")
  SELECT i.id, i.key, i.label_ar, i.label_en, i.legacy, g."id", i.pos,
         CASE WHEN i.archived THEN CURRENT_TIMESTAMP END, CURRENT_TIMESTAMP
  FROM ${TYPE} i
  JOIN "ProjectTypeGroup" g ON g."slug" = i.group_slug
  ON CONFLICT ("key") DO UPDATE SET
    "labelAr" = EXCLUDED."labelAr",
    "labelEn" = EXCLUDED."labelEn",
    "legacyType" = EXCLUDED."legacyType",
    "groupId" = EXCLUDED."groupId",
    "position" = EXCLUDED."position",
    "archivedAt" = ${archivedAtOnConflict("e")},
    "updatedAt" = CURRENT_TIMESTAMP
  WHERE (e."labelAr", e."labelEn", e."legacyType", e."groupId", e."position",
         e."archivedAt" IS NULL)
        IS DISTINCT FROM
        (EXCLUDED."labelAr", EXCLUDED."labelEn", EXCLUDED."legacyType",
         EXCLUDED."groupId", EXCLUDED."position", EXCLUDED."archivedAt" IS NULL);
  GET DIAGNOSTICS types_upserted = ROW_COUNT;

  -- Left out: archived in their group (stored keys keep their label).
  WITH left_out AS (
    SELECT e."id",
           (SELECT count(*) FROM ${TYPE} i
              JOIN "ProjectTypeGroup" g ON g."slug" = i.group_slug
            WHERE g."id" = e."groupId")::integer
             + (row_number() OVER (PARTITION BY e."groupId" ORDER BY e."position", e."id"))::integer
             - 1 AS pos
    FROM "ProjectTypeEntry" e
    WHERE NOT EXISTS (SELECT 1 FROM ${TYPE} i WHERE i.key = e."key")
  )
  UPDATE "ProjectTypeEntry" e
  SET "archivedAt" = COALESCE(e."archivedAt", CURRENT_TIMESTAMP),
      "position" = l.pos,
      "updatedAt" = CURRENT_TIMESTAMP
  FROM left_out l
  WHERE e."id" = l."id" AND (e."archivedAt" IS NULL OR e."position" <> l.pos);
  GET DIAGNOSTICS types_left_out = ROW_COUNT;

  tree_rows := groups_upserted + groups_left_out + types_upserted + types_left_out;`;

/**
 * 3. Old values whose key changed. Projects still on the key their value
 * used to map to move to the new one (the sync trigger sets `type` to the
 * new key's legacyType, which is that value). Snapshots record the key the
 * project now has, so re-review shows no phantom change; a snapshot from
 * before keys existed gets the key spelled out. Saved searches naming an
 * old key follow its projects. `updatedAt` stays: nobody edited them.
 */
const REKEY_SQL = `  -- 3. Old values whose key changed.
  UPDATE "Project" p
  SET "typeKey" = m.new_key
  FROM ${MAP} m JOIN ${OLD_MAP} o ON o.legacy = m.legacy
  WHERE p."type" = m.legacy
    AND p."typeKey" = o.old_key
    AND o.old_key IS DISTINCT FROM m.new_key;
  GET DIAGNOSTICS projects_rekeyed = ROW_COUNT;

  UPDATE "Project" p
  SET "approvedSnapshot" =
        jsonb_set(p."approvedSnapshot", '{fields,typeKey}', to_jsonb(m.new_key))
  FROM ${MAP} m JOIN ${OLD_MAP} o ON o.legacy = m.legacy
  WHERE p."approvedSnapshot" -> 'fields' ->> 'type' = m.legacy::text
    AND (p."approvedSnapshot" -> 'fields' -> 'typeKey' IS NULL
         OR p."approvedSnapshot" -> 'fields' ->> 'typeKey' = o.old_key)
    AND (p."approvedSnapshot" -> 'fields' ->> 'typeKey') IS DISTINCT FROM m.new_key;
  GET DIAGNOSTICS snapshots_rewritten = ROW_COUNT;

  UPDATE "SavedSearch" s
  SET "filters" = jsonb_set(s."filters", '{projectTypeKey}', to_jsonb(m.new_key))
  FROM ${MAP} m JOIN ${OLD_MAP} o ON o.legacy = m.legacy
  WHERE s."filters" ->> 'projectTypeKey' = o.old_key
    AND o.old_key IS DISTINCT FROM m.new_key;
  GET DIAGNOSTICS searches_rewritten = ROW_COUNT;`;

const RETYPE_SQL = `  -- 4. A key whose legacyType the file changed: its projects follow (the
  -- trigger sees \`type\` = the key's legacyType and keeps the key).
  UPDATE "Project" p
  SET "type" = e."legacyType"
  FROM "ProjectTypeEntry" e
  WHERE e."key" = p."typeKey" AND p."type" <> e."legacyType";
  GET DIAGNOSTICS projects_retyped = ROW_COUNT;`;

const BUMP_SQL = `  -- 5. One revision bump, only when the list changed (phones refresh by ETag).
  IF tree_rows > 0 THEN
    INSERT INTO "ProjectTypeTaxonomyMeta" ("id", "revision", "updatedAt")
    VALUES (${PROJECT_TYPE_TAXONOMY_META_ID}, 1, CURRENT_TIMESTAMP)
    ON CONFLICT ("id") DO UPDATE
      SET "revision" = "ProjectTypeTaxonomyMeta"."revision" + 1,
          "updatedAt" = CURRENT_TIMESTAMP;
    revision_bumped := true;
  END IF;`;

export const IMPORT_COUNTERS = [
  "groups_upserted",
  "groups_left_out",
  "types_upserted",
  "types_left_out",
  "tree_rows",
  "map_changes",
  "projects_rekeyed",
  "snapshots_rewritten",
  "searches_rewritten",
  "projects_retyped",
] as const;

export const TREE_SQL = [GROUPS_SQL, TYPES_SQL].join("\n\n");
export const PROJECTS_SQL = [REKEY_SQL, RETYPE_SQL].join("\n\n");
export { BUMP_SQL };
