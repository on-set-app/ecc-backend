/**
 * Write the project type migration from PROJECT_TYPE_TAXONOMY_SEED and
 * LEGACY_PROJECT_TYPE_MAP (round 4 set 3).
 *
 *   pnpm data:project-type-sql           # (re)write the migration file
 *   pnpm data:project-type-sql --check   # exit 1 when the file is stale
 *
 * Run it after changing the seed or the map. See
 * src/modules/project-type-taxonomy/seed/project-type-migration-sql.ts for
 * when a content change regenerates this file and when it needs a new
 * migration instead.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import {
  LEGACY_PROJECT_TYPE_MAP,
  PROJECT_TYPE_TAXONOMY_SEED,
} from "../src/shared/taxonomy/project-type-seed";
import {
  buildProjectTypeMigrationSql,
  PROJECT_TYPE_MIGRATION_FILE,
} from "../src/modules/project-type-taxonomy/seed/project-type-migration-sql";

function main(): void {
  const { values } = parseArgs({
    options: { check: { type: "boolean", default: false } },
    strict: true,
  });
  const target = join(__dirname, "..", PROJECT_TYPE_MIGRATION_FILE);
  const sql = buildProjectTypeMigrationSql(
    PROJECT_TYPE_TAXONOMY_SEED,
    LEGACY_PROJECT_TYPE_MAP,
  );

  if (values.check) {
    let current = "";
    try {
      current = readFileSync(target, "utf8");
    } catch {
      // Missing file reads as stale.
    }
    if (current !== sql) {
      process.stderr.write(
        `${PROJECT_TYPE_MIGRATION_FILE} is stale; run pnpm data:project-type-sql\n`,
      );
      process.exit(1);
    }
    process.stdout.write(`${PROJECT_TYPE_MIGRATION_FILE} is up to date\n`);
    return;
  }

  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, sql);
  process.stdout.write(`wrote ${PROJECT_TYPE_MIGRATION_FILE}\n`);
}

main();
