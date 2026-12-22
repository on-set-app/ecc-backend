import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { ProjectType, ProjectTypeTaxonomyView } from "@shared";

import {
  generatedMigrationState,
  migrationSha256,
} from "../project-type-shipped-migrations";

import {
  buildLegacyProjectTypeKeySql,
  buildProjectTypeMigrationSql,
  buildProjectTypeSeedSql,
  PROJECT_TYPE_BASE_MIGRATION,
  PROJECT_TYPE_MIGRATION_FILE,
  PROJECT_TYPE_SEED_STATEMENT_SEPARATOR,
} from "./project-type-migration-sql";
import {
  PROVISIONAL_LEGACY_PROJECT_TYPE_MAP as IDENTITY,
  PROVISIONAL_PROJECT_TYPE_SEED as PROVISIONAL,
} from "./provisional-project-types";

const REPO_ROOT = join(__dirname, "../../../..");

function tinySeed(): ProjectTypeTaxonomyView {
  return {
    revision: 0,
    groups: [
      {
        id: "ptg_x",
        slug: "x",
        name: { ar: "مجموعة", en: "Director's cut" },
        archived: true,
        types: [
          {
            id: "pt_x",
            key: "ROCK_N_ROLL",
            label: { ar: "روك", en: "Rock 'n' roll" },
            archived: false,
            legacyType: "MUSIC_VIDEO",
          },
        ],
      },
    ],
  };
}

describe("buildProjectTypeSeedSql", () => {
  it("inserts every seed group and type idempotently", () => {
    const sql = buildProjectTypeSeedSql(PROVISIONAL);
    for (const group of PROVISIONAL.groups) {
      expect(sql).toContain(`'${group.id}'`);
      for (const type of group.types) expect(sql).toContain(`'${type.key}'`);
    }
    const inserts = sql.match(/INSERT INTO/g) ?? [];
    const conflicts = sql.match(/ON CONFLICT DO NOTHING/g) ?? [];
    expect(inserts).toHaveLength(3);
    expect(conflicts.length).toBe(inserts.length);
  });

  it("takes labels, flags and order from the seed it is given, quoting safely", () => {
    const sql = buildProjectTypeSeedSql(tinySeed());
    expect(sql).toContain(
      `('ptg_x', 'x', 'مجموعة', 'Director''s cut', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    );
    expect(sql).toContain(
      `('pt_x', 'ROCK_N_ROLL', 'روك', 'Rock ''n'' roll', 'MUSIC_VIDEO', 'ptg_x', 0, NULL, CURRENT_TIMESTAMP)`,
    );
  });

  it("starts the revision counter at 1", () => {
    expect(buildProjectTypeSeedSql(tinySeed())).toContain(
      `INSERT INTO "ProjectTypeTaxonomyMeta" ("id", "revision", "updatedAt") VALUES (1, 1, CURRENT_TIMESTAMP) ON CONFLICT DO NOTHING;`,
    );
  });

  it("separates statements so a caller can run them one by one", () => {
    const statements = buildProjectTypeSeedSql(tinySeed()).split(
      PROJECT_TYPE_SEED_STATEMENT_SEPARATOR,
    );
    expect(statements).toHaveLength(3);
  });
});

describe("buildLegacyProjectTypeKeySql", () => {
  it("maps every old value to its key", () => {
    const sql = buildLegacyProjectTypeKeySql(IDENTITY);
    for (const [legacy, key] of Object.entries(IDENTITY)) {
      expect(sql).toContain(`WHEN '${legacy}' THEN '${key}'`);
    }
    expect(sql).toContain(
      `CREATE OR REPLACE FUNCTION "project_type_legacy_key"`,
    );
  });

  it("keeps the fixed search_path when an import replaces the function", () => {
    expect(buildLegacyProjectTypeKeySql(IDENTITY)).toContain(
      `IMMUTABLE SET search_path = public AS $fn$`,
    );
  });

  it("follows a non-identity map", () => {
    const map: Record<ProjectType, string> = {
      ...IDENTITY,
      FILM: "FEATURE_FILM",
    };
    expect(buildLegacyProjectTypeKeySql(map)).toContain(
      `WHEN 'FILM' THEN 'FEATURE_FILM'`,
    );
  });
});

describe("buildProjectTypeMigrationSql", () => {
  const sql = buildProjectTypeMigrationSql(PROVISIONAL, IDENTITY);

  it("seeds, then backfills, then tightens the column, then installs the sync trigger", () => {
    const order = [
      `CREATE TABLE IF NOT EXISTS "ProjectTypeEntry"`,
      `INSERT INTO "ProjectTypeEntry"`,
      `ADD COLUMN IF NOT EXISTS "typeKey" TEXT`,
      `CREATE OR REPLACE FUNCTION "project_type_legacy_key"`,
      `SET "typeKey" = "project_type_legacy_key"("type")`,
      `ALTER COLUMN "typeKey" SET NOT NULL`,
      `"Project_typeKey_fkey"`,
      `CREATE TRIGGER "Project_type_key_sync"`,
    ].map((fragment) => sql.indexOf(fragment));
    for (const position of order) expect(position).toBeGreaterThan(0);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("re-runs safely: guarded DDL and a backfill that only fills empty keys", () => {
    expect(sql).not.toMatch(/CREATE TABLE "/);
    expect(sql).not.toMatch(/CREATE (UNIQUE )?INDEX "/);
    expect(sql).toContain(`WHERE "typeKey" IS NULL`);
    expect(sql).toContain(`DROP TRIGGER IF EXISTS "Project_type_key_sync"`);
  });
});

describe("the sync trigger", () => {
  it("locks the key's row while reading its legacyType (waits for an admin change)", () => {
    const sql = buildProjectTypeMigrationSql(PROVISIONAL, IDENTITY);
    expect(sql).toMatch(
      /SELECT e\."legacyType" INTO key_legacy\s+FROM "ProjectTypeEntry" e\s+WHERE e\."key" = NEW\."typeKey"\s+FOR SHARE;/,
    );
  });
});

describe("committed project type migration", () => {
  const committed = readFileSync(
    join(REPO_ROOT, PROJECT_TYPE_MIGRATION_FILE),
    "utf8",
  );
  const generate = () => buildProjectTypeMigrationSql(PROVISIONAL, IDENTITY);

  it("matches the generator until it ships, then stays as shipped (`pnpm data:project-type-sql`)", () => {
    expect(["fresh", "frozen"]).toContain(
      generatedMigrationState(PROJECT_TYPE_BASE_MIGRATION, committed, generate),
    );
  });

  it("is never regenerated once shipped, only checked by hash", () => {
    const shipped = {
      [PROJECT_TYPE_BASE_MIGRATION]: migrationSha256(committed),
    };
    const moved = () => "the generator moved on";
    expect(
      generatedMigrationState(
        PROJECT_TYPE_BASE_MIGRATION,
        committed,
        moved,
        shipped,
      ),
    ).toBe("frozen");
    expect(
      generatedMigrationState(
        PROJECT_TYPE_BASE_MIGRATION,
        `${committed}-- edited\n`,
        generate,
        shipped,
      ),
    ).toBe("edited");
    expect(
      generatedMigrationState(
        PROJECT_TYPE_BASE_MIGRATION,
        committed,
        moved,
        {},
      ),
    ).toBe("stale");
  });
});
