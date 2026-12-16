/**
 * Write the base project type migration (round 4 set 3) from the frozen
 * provisional list.
 *
 *   pnpm data:project-type-sql           # (re)write it, until it ships
 *   pnpm data:project-type-sql --check   # exit 1 when stale or edited
 *
 * A shipped migration (SHIPPED_PROJECT_TYPE_MIGRATIONS) is never rewritten;
 * --check only verifies its hash. Content changes are content imports:
 * docs/round-4/PROJECT-TYPE-IMPORT.md.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import {
  generatedMigrationState,
  migrationSha256,
} from "../src/modules/project-type-taxonomy/project-type-shipped-migrations";
import {
  buildProjectTypeMigrationSql,
  PROJECT_TYPE_BASE_MIGRATION,
  PROJECT_TYPE_MIGRATION_FILE,
} from "../src/modules/project-type-taxonomy/seed/project-type-migration-sql";
import {
  PROVISIONAL_LEGACY_PROJECT_TYPE_MAP,
  PROVISIONAL_PROJECT_TYPE_SEED,
} from "../src/modules/project-type-taxonomy/seed/provisional-project-types";

function readCurrent(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return ""; // Missing reads as stale.
  }
}

function main(): void {
  const { values } = parseArgs({
    options: { check: { type: "boolean", default: false } },
    strict: true,
  });
  const target = join(__dirname, "..", PROJECT_TYPE_MIGRATION_FILE);
  const generate = () =>
    buildProjectTypeMigrationSql(
      PROVISIONAL_PROJECT_TYPE_SEED,
      PROVISIONAL_LEGACY_PROJECT_TYPE_MAP,
    );
  const current = readCurrent(target);
  const state = generatedMigrationState(
    PROJECT_TYPE_BASE_MIGRATION,
    current,
    generate,
  );
  process.stdout.write(
    `${PROJECT_TYPE_MIGRATION_FILE}: ${state} (sha256 ${migrationSha256(current)})\n`,
  );
  if (state === "edited") process.exit(1);
  if (state === "frozen" || state === "fresh") return;
  if (values.check) process.exit(1);

  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, generate());
  process.stdout.write(`wrote ${PROJECT_TYPE_MIGRATION_FILE}\n`);
}

main();
