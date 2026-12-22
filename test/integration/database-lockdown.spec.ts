import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { PrismaClient } from "@prisma/client";

import {
  disconnectTestPrisma,
  getTestPrisma,
  withRollback,
} from "../helpers/database-test-helper";

// =============================================================================
// Migration 20261222200000_supabase_lockdown, and the rule it starts.
// -----------------------------------------------------------------------------
// Production runs on Supabase, whose Data API serves the public schema to the
// `anon` and `authenticated` roles. Every table in public keeps row level
// security on (no policies: only the owner, which is the API, reads or writes),
// so a new model's migration must turn it on for its table:
//   ALTER TABLE "NewModel" ENABLE ROW LEVEL SECURITY;
// The first test fails, naming the table, until it does.
// =============================================================================

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261222200000_supabase_lockdown/migration.sql",
  ),
  "utf8",
);

const API_ROLES = ["anon", "authenticated"] as const;

/** Tables in public with row level security off, extension tables aside. */
async function tablesWithoutRls(db: PrismaClient): Promise<string[]> {
  const rows = await db.$queryRaw<{ relname: string }[]>`
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relrowsecurity
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
      )
    ORDER BY c.relname`;
  return rows.map((row) => row.relname);
}

describe("database lock-down (Supabase Data API)", () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = getTestPrisma();
  });

  afterAll(async () => {
    await disconnectTestPrisma();
  });

  it("every table in public has row level security on", async () => {
    expect(await tablesWithoutRls(prisma)).toEqual([]);
  });

  it("the Project type functions have a fixed search_path", async () => {
    const rows = await prisma.$queryRaw<
      { proname: string; proconfig: string[] | null }[]
    >`
      SELECT p.proname, p.proconfig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('project_type_legacy_key', 'project_type_key_sync')
      ORDER BY p.proname`;
    expect(rows).toEqual([
      { proname: "project_type_key_sync", proconfig: ["search_path=public"] },
      { proname: "project_type_legacy_key", proconfig: ["search_path=public"] },
    ]);
  });

  it("the Project type trigger still works, whatever the caller's search_path", async () => {
    await withRollback(async (tx) => {
      // A key whose old value differs from it, so the trigger has work to do.
      const [group] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "ProjectTypeGroup" ORDER BY "position" LIMIT 1`;
      expect(group).toBeDefined();
      const entry = { key: "LOCKDOWN_PROBE_TALK", legacyType: "TV" };
      await tx.$executeRaw`
        INSERT INTO "ProjectTypeEntry" ("id", "key", "labelAr", "labelEn", "legacyType", "groupId", "position", "updatedAt")
        VALUES ('lockdown-probe', ${entry.key}, 'probe', 'probe', 'TV', ${group.id}, 999, CURRENT_TIMESTAMP)`;
      // A copy of Project's two columns under the same trigger function.
      await tx.$executeRawUnsafe(
        `CREATE TABLE public."TypeSyncProbe" ("id" text PRIMARY KEY, "type" public."ProjectType" NOT NULL, "typeKey" text)`,
      );
      await tx.$executeRawUnsafe(
        `CREATE TRIGGER "TypeSyncProbe_sync" BEFORE INSERT OR UPDATE OF "type", "typeKey"
         ON public."TypeSyncProbe" FOR EACH ROW EXECUTE FUNCTION public."project_type_key_sync"()`,
      );
      // The key an old COMMERCIAL value maps to now (an import may move it).
      const [mapped] = await tx.$queryRawUnsafe<{ key: string }[]>(
        `SELECT public."project_type_legacy_key"('COMMERCIAL'::public."ProjectType") AS "key"`,
      );
      // The functions find their tables and types on their own search_path.
      await tx.$executeRawUnsafe(`SET LOCAL search_path = pg_catalog`);
      await tx.$executeRawUnsafe(
        `INSERT INTO public."TypeSyncProbe" ("id", "type", "typeKey") VALUES ('by-key', 'FILM', $1)`,
        entry.key,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO public."TypeSyncProbe" ("id", "type") VALUES ('by-type', 'COMMERCIAL')`,
      );
      const rows = await tx.$queryRawUnsafe<
        { id: string; type: string; typeKey: string }[]
      >(
        `SELECT "id", "type"::text AS "type", "typeKey" FROM public."TypeSyncProbe" ORDER BY "id"`,
      );
      await tx.$executeRawUnsafe(`RESET search_path`);
      expect(rows).toEqual([
        { id: "by-key", type: entry.legacyType, typeKey: entry.key },
        { id: "by-type", type: "COMMERCIAL", typeKey: mapped.key },
      ]);
    });
  });

  it("with the Data API roles present, re-running it closes a new table to them", async () => {
    await withRollback(async (tx) => {
      // Supabase's setup, inside this rolled-back transaction: the two roles, and
      // default privileges that hand them every new table in public.
      for (const role of API_ROLES) {
        await tx.$executeRawUnsafe(
          `DO $$ BEGIN
             IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
               CREATE ROLE ${role} NOLOGIN;
             END IF;
           END $$`,
        );
        await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO ${role}`);
        await tx.$executeRawUnsafe(
          `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${role}`,
        );
        await tx.$executeRawUnsafe(
          `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO ${role}`,
        );
      }
      await tx.$executeRawUnsafe(
        `CREATE TABLE public."LockdownProbe" (id serial PRIMARY KEY, note text)`,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO public."LockdownProbe" (note) VALUES ('owner row')`,
      );
      expect(await tablesWithoutRls(tx)).toEqual(["LockdownProbe"]);
      for (const role of API_ROLES) {
        expect(await canSelect(tx, role, 'public."LockdownProbe"')).toBe(true);
      }

      await tx.$executeRawUnsafe(MIGRATION_SQL);

      expect(await tablesWithoutRls(tx)).toEqual([]);
      for (const role of API_ROLES) {
        expect(await canSelect(tx, role, 'public."LockdownProbe"')).toBe(false);
        expect(await canSelect(tx, role, 'public."User"')).toBe(false);
        const [seq] = await tx.$queryRawUnsafe<{ usable: boolean }[]>(
          `SELECT has_sequence_privilege('${role}', 'public."LockdownProbe_id_seq"', 'USAGE') AS usable`,
        );
        expect(seq.usable).toBe(false);
      }

      // A table created after it is not handed to them either.
      await tx.$executeRawUnsafe(
        `CREATE TABLE public."LockdownProbeLater" (id int)`,
      );
      for (const role of API_ROLES) {
        expect(await canSelect(tx, role, 'public."LockdownProbeLater"')).toBe(
          false,
        );
      }

      // Granted back by hand, a role still reads no row: no policy lets it.
      await tx.$executeRawUnsafe(
        `GRANT SELECT ON public."LockdownProbe" TO anon`,
      );
      await tx.$executeRawUnsafe(`SET LOCAL ROLE anon`);
      const [seen] = await tx.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM public."LockdownProbe"`,
      );
      await tx.$executeRawUnsafe(`RESET ROLE`);
      expect(seen.n).toBe(0);
      const [owner] = await tx.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM public."LockdownProbe"`,
      );
      expect(owner.n).toBe(1);
    });
  });
});

async function canSelect(
  db: PrismaClient,
  role: string,
  table: string,
): Promise<boolean> {
  const [row] = await db.$queryRawUnsafe<{ ok: boolean }[]>(
    `SELECT has_table_privilege('${role}', '${table}', 'SELECT') AS ok`,
  );
  return row.ok;
}
