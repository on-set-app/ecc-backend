import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Prisma, PrismaClient } from "@prisma/client";

import {
  LEGACY_PROJECT_TYPE_MAP,
  PROJECT_TYPE_TAXONOMY_SEED,
  ProjectTypeValues,
  type ProjectType,
} from "@shared";

import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";
import { splitSqlStatements } from "../helpers/project-types";

// =============================================================================
// Round 4 set 3 — migration 20261216110000_project_types, from the
// pre-migration shape. Global setup already deployed it on `public`; this
// spec builds a minimal old "Project" (with the old enum) in a scratch schema,
// runs the SAME file there — twice, it is re-runnable — and checks the
// backfill (typeKey = LEGACY_PROJECT_TYPE_MAP[type] for every row, deleted
// ones included, nothing else touched) and the trigger that keeps type and
// typeKey in step for writers that only know one of them.
// =============================================================================

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261216110000_project_types/migration.sql",
  ),
  "utf8",
);
const SCHEMA = "r4s3_project_type_migration";
const ROWS_PER_VALUE = 2;
const TX_TIMEOUT_MS = 60_000;

type Tx = Prisma.TransactionClient;

interface ProjectRow {
  id: string;
  type: ProjectType;
  typeKey: string;
  title: string;
}

describe("integration — project types migration (round 4 set 3)", () => {
  let prisma: PrismaClient;

  /** Everything runs on one connection with the scratch schema first. */
  function inScratch<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${SCHEMA}"`);
        return fn(tx);
      },
      { timeout: TX_TIMEOUT_MS, maxWait: TX_TIMEOUT_MS },
    );
  }

  async function migrate(tx: Tx): Promise<void> {
    for (const statement of splitSqlStatements(MIGRATION_SQL)) {
      await tx.$executeRawUnsafe(statement);
    }
  }

  const rows = (tx: Tx) =>
    tx.$queryRawUnsafe<ProjectRow[]>(
      `SELECT "id", "type"::text AS "type", "typeKey", "title" FROM "Project" ORDER BY "id"`,
    );
  const row = async (tx: Tx, id: string) =>
    (
      await tx.$queryRawUnsafe<ProjectRow[]>(
        `SELECT "id", "type"::text AS "type", "typeKey", "title" FROM "Project" WHERE "id" = $1`,
        id,
      )
    )[0];

  beforeAll(async () => {
    prisma = getTestPrisma();
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await prisma.$executeRawUnsafe(`CREATE SCHEMA "${SCHEMA}"`);
    await inScratch(async (tx) => {
      const values = ProjectTypeValues.map((v) => `'${v}'`).join(", ");
      await tx.$executeRawUnsafe(
        `CREATE TYPE "ProjectType" AS ENUM (${values})`,
      );
      await tx.$executeRawUnsafe(
        `CREATE TABLE "Project" (
           "id" TEXT PRIMARY KEY,
           "title" TEXT NOT NULL,
           "type" "ProjectType" NOT NULL,
           "deletedAt" TIMESTAMP(3)
         )`,
      );
      for (const value of ProjectTypeValues) {
        for (let n = 0; n < ROWS_PER_VALUE; n += 1) {
          await tx.$executeRawUnsafe(
            `INSERT INTO "Project" ("id", "title", "type", "deletedAt")
             VALUES ($1, $2, $3::"ProjectType", $4)`,
            `${value}-${n}`,
            `Old ${value} ${n}`,
            value,
            n === 0 ? null : new Date("2026-01-01T00:00:00.000Z"),
          );
        }
      }
    });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await disconnectTestPrisma();
  });

  it("splits the file into whole statements (function bodies intact)", () => {
    const statements = splitSqlStatements(MIGRATION_SQL);
    expect(
      statements.filter((s) => s.startsWith("CREATE OR REPLACE FUNCTION")),
    ).toHaveLength(2);
    expect(statements.every((s) => !s.startsWith("--"))).toBe(true);
  });

  it("seeds the list, backfills every project by the map and is safe to run again", async () => {
    await inScratch(async (tx) => {
      await migrate(tx);

      const after = await rows(tx);
      expect(after).toHaveLength(ProjectTypeValues.length * ROWS_PER_VALUE);
      for (const project of after) {
        expect(project.typeKey).toBe(LEGACY_PROJECT_TYPE_MAP[project.type]);
        expect(project.title).toBe(
          `Old ${project.type} ${project.id.slice(-1)}`,
        );
      }
      // The read-only count query from the migration header.
      const counts = await tx.$queryRawUnsafe<
        { type: string; typeKey: string; n: number }[]
      >(
        `SELECT "type"::text AS "type", "typeKey", count(*)::int AS n FROM "Project" GROUP BY 1, 2 ORDER BY 1`,
      );
      expect(counts).toHaveLength(ProjectTypeValues.length);
      expect(counts.every((c) => c.n === ROWS_PER_VALUE)).toBe(true);

      const types = await tx.$queryRawUnsafe<{ key: string; legacy: string }[]>(
        `SELECT "key", "legacyType"::text AS legacy FROM "ProjectTypeEntry" ORDER BY "position"`,
      );
      expect(types.map((t) => t.key)).toEqual(
        PROJECT_TYPE_TAXONOMY_SEED.groups.flatMap((g) =>
          g.types.map((t) => t.key),
        ),
      );
      const nullable = await tx.$queryRawUnsafe<{ is_nullable: string }[]>(
        `SELECT is_nullable FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'Project' AND column_name = 'typeKey'`,
        SCHEMA,
      );
      expect(nullable[0]?.is_nullable).toBe("NO");

      // Second run: no error, nothing duplicated, nothing moved.
      await tx.$executeRawUnsafe(
        `UPDATE "ProjectTypeTaxonomyMeta" SET "revision" = 7`,
      );
      await migrate(tx);
      expect(await rows(tx)).toEqual(after);
      const [meta] = await tx.$queryRawUnsafe<{ revision: number }[]>(
        `SELECT "revision" FROM "ProjectTypeTaxonomyMeta"`,
      );
      expect(meta?.revision).toBe(7);
      const [{ n }] = await tx.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM "ProjectTypeEntry"`,
      );
      expect(n).toBe(types.length);
    });
  });

  it("keeps type and typeKey in step for writers that send only one", async () => {
    await inScratch(async (tx) => {
      // A finer key for TV, as an admin would add it.
      await tx.$executeRawUnsafe(
        `INSERT INTO "ProjectTypeEntry" ("id", "key", "labelAr", "labelEn", "legacyType", "groupId", "position", "updatedAt")
         VALUES ('pt_talk', 'TALK_SHOW', 'برنامج حواري', 'Talk show', 'TV', 'ptg_general', 99, CURRENT_TIMESTAMP)
         ON CONFLICT DO NOTHING`,
      );

      // The previous API revision writes `type` only: the key is mapped.
      await tx.$executeRawUnsafe(
        `INSERT INTO "Project" ("id", "title", "type") VALUES ('old-api', 'x', 'COMMERCIAL')`,
      );
      expect(await row(tx, "old-api")).toMatchObject({
        type: "COMMERCIAL",
        typeKey: LEGACY_PROJECT_TYPE_MAP.COMMERCIAL,
      });

      // A key wins over a type that disagrees with it.
      await tx.$executeRawUnsafe(
        `INSERT INTO "Project" ("id", "title", "type", "typeKey") VALUES ('talk', 'x', 'EVENT', 'TALK_SHOW')`,
      );
      expect(await row(tx, "talk")).toMatchObject({
        type: "TV",
        typeKey: "TALK_SHOW",
      });

      // Writing back the key's own legacy value never coarsens the key…
      await tx.$executeRawUnsafe(
        `UPDATE "Project" SET "type" = 'TV', "title" = 'y' WHERE "id" = 'talk'`,
      );
      expect(await row(tx, "talk")).toMatchObject({
        type: "TV",
        typeKey: "TALK_SHOW",
      });
      // …a different one maps to its key…
      await tx.$executeRawUnsafe(
        `UPDATE "Project" SET "type" = 'FILM' WHERE "id" = 'talk'`,
      );
      expect(await row(tx, "talk")).toMatchObject({
        type: "FILM",
        typeKey: LEGACY_PROJECT_TYPE_MAP.FILM,
      });
      // …and a new key brings its legacy value along.
      await tx.$executeRawUnsafe(
        `UPDATE "Project" SET "typeKey" = 'TALK_SHOW' WHERE "id" = 'talk'`,
      );
      expect(await row(tx, "talk")).toMatchObject({
        type: "TV",
        typeKey: "TALK_SHOW",
      });

      // An unknown key is refused by the foreign key.
      await tx.$executeRawUnsafe(`SAVEPOINT unknown_key`);
      await expect(
        tx.$executeRawUnsafe(
          `INSERT INTO "Project" ("id", "title", "type", "typeKey") VALUES ('bad', 'x', 'TV', 'PODCAST')`,
        ),
      ).rejects.toThrow(/Project_typeKey_fkey/);
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT unknown_key`);
      // A referenced type cannot be deleted (archive instead).
      await tx.$executeRawUnsafe(`SAVEPOINT referenced`);
      await expect(
        tx.$executeRawUnsafe(
          `DELETE FROM "ProjectTypeEntry" WHERE "key" = 'TALK_SHOW'`,
        ),
      ).rejects.toThrow(/Project_typeKey_fkey/);
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT referenced`);
    });
  });
});
