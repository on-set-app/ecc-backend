/**
 * Write the project type content import migrations (round 4 set 3).
 *
 *   pnpm data:project-type-import-sql           # (re)write every unshipped one
 *   pnpm data:project-type-import-sql --check   # exit 1 when one is stale
 *
 * Reads every prisma/project-type-imports/<migration>.json and writes
 * prisma/migrations/<migration>/migration.sql. A file that breaks a rule is
 * reported issue by issue and nothing is written for it. A migration listed
 * in SHIPPED_PROJECT_TYPE_MIGRATIONS has run where it matters: it is frozen,
 * never rewritten, and --check only verifies its hash. Workflow:
 * docs/round-4/PROJECT-TYPE-IMPORT.md.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { ZodError } from "zod";

import {
  formatProjectTypeImportIssues,
  parseProjectTypeImport,
} from "../src/modules/project-type-taxonomy/import/project-type-import.schema";
import {
  buildProjectTypeImportSql,
  describeProjectTypeImport,
  PROJECT_TYPE_IMPORT_EXTENSION,
  PROJECT_TYPE_IMPORTS_DIR,
  projectTypeImportFile,
  projectTypeImportMigrationFile,
} from "../src/modules/project-type-taxonomy/import/project-type-import-sql";
import {
  generatedMigrationState,
  migrationSha256,
} from "../src/modules/project-type-taxonomy/project-type-shipped-migrations";

const REPO_ROOT = join(__dirname, "..");

function readCurrent(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return ""; // Missing reads as stale.
  }
}

/** The migration SQL for one content file, or the reasons it has none. */
function generate(migration: string): { sql: string } | { errors: string[] } {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(join(REPO_ROOT, projectTypeImportFile(migration)), "utf8"),
    );
    const content = parseProjectTypeImport(raw);
    const sql = buildProjectTypeImportSql(content, migration);
    for (const line of describeProjectTypeImport(content)) {
      process.stdout.write(`  ${line}\n`);
    }
    return { sql };
  } catch (error) {
    if (error instanceof ZodError) {
      return { errors: formatProjectTypeImportIssues(error) };
    }
    return { errors: [error instanceof Error ? error.message : String(error)] };
  }
}

/** Handles one content file; false when the run must fail. */
function handle(migration: string, check: boolean): boolean {
  const target = projectTypeImportMigrationFile(migration);
  const path = join(REPO_ROOT, target);
  process.stdout.write(`${projectTypeImportFile(migration)}\n`);
  const current = readCurrent(path);
  let result: { sql: string } | { errors: string[] } | undefined;
  const state = generatedMigrationState(migration, current, () => {
    result = generate(migration);
    return "sql" in result ? result.sql : "";
  });
  process.stdout.write(
    `  ${target}: ${state} (sha256 ${migrationSha256(current)})\n`,
  );
  if (state === "frozen" || state === "fresh") return true;
  if (state === "edited") {
    process.stderr.write(
      `  ✗ shipped and edited since: restore ${target}, never regenerate it\n`,
    );
    return false;
  }
  if (result !== undefined && "errors" in result) {
    for (const line of result.errors) process.stderr.write(`  ✗ ${line}\n`);
    return false;
  }
  if (check || result === undefined) {
    process.stdout.write(`  stale; run pnpm data:project-type-import-sql\n`);
    return false;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, result.sql);
  process.stdout.write(
    `  wrote ${target} (sha256 ${migrationSha256(result.sql)})\n`,
  );
  return true;
}

function main(): void {
  const { values } = parseArgs({
    options: { check: { type: "boolean", default: false } },
    strict: true,
  });
  const dir = join(REPO_ROOT, PROJECT_TYPE_IMPORTS_DIR);
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((file) => file.endsWith(PROJECT_TYPE_IMPORT_EXTENSION))
        .sort()
    : [];
  if (files.length === 0) {
    process.stdout.write(`no content files in ${PROJECT_TYPE_IMPORTS_DIR}/\n`);
    return;
  }
  let failed = false;
  for (const file of files) {
    const migration = basename(file, PROJECT_TYPE_IMPORT_EXTENSION);
    if (!handle(migration, values.check)) failed = true;
  }
  if (failed) process.exit(1);
}

main();
