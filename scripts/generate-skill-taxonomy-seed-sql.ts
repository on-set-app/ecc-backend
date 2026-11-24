/**
 * Write the skill taxonomy migration from SKILL_TAXONOMY_SEED (round 3).
 *
 *   pnpm data:skill-taxonomy-sql           # (re)write the migration file
 *   pnpm data:skill-taxonomy-sql --check   # exit 1 when the file is stale
 *
 * Run it after changing the seed (labels from the Arabic review, …) and
 * BEFORE the migration ships; once it has run in production, change the live
 * taxonomy from the admin instead. See
 * src/modules/skill-taxonomy/seed/skill-taxonomy-migration-sql.ts.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { SKILL_TAXONOMY_SEED } from "../src/shared/taxonomy/skill-taxonomy";
import {
  buildSkillTaxonomyMigrationSql,
  SKILL_TAXONOMY_MIGRATION_FILE,
} from "../src/modules/skill-taxonomy/seed/skill-taxonomy-migration-sql";

function main(): void {
  const { values } = parseArgs({
    options: { check: { type: "boolean", default: false } },
    strict: true,
  });
  const target = join(__dirname, "..", SKILL_TAXONOMY_MIGRATION_FILE);
  const sql = buildSkillTaxonomyMigrationSql(SKILL_TAXONOMY_SEED);

  if (values.check) {
    let current = "";
    try {
      current = readFileSync(target, "utf8");
    } catch {
      // Missing file reads as stale.
    }
    if (current !== sql) {
      process.stderr.write(
        `${SKILL_TAXONOMY_MIGRATION_FILE} is stale; run pnpm data:skill-taxonomy-sql\n`,
      );
      process.exit(1);
    }
    process.stdout.write(`${SKILL_TAXONOMY_MIGRATION_FILE} is up to date\n`);
    return;
  }

  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, sql);
  process.stdout.write(`wrote ${SKILL_TAXONOMY_MIGRATION_FILE}\n`);
}

main();
