/**
 * Write the skills content import migrations (round 4 set 3, B2).
 *
 *   pnpm data:skill-taxonomy-import-sql           # (re)write every migration
 *   pnpm data:skill-taxonomy-import-sql --check   # exit 1 when one is stale
 *
 * Reads every prisma/skill-taxonomy-imports/<migration>.json and writes
 * prisma/migrations/<migration>/migration.sql. A file that breaks a rule, or
 * uses a level scale whose enum value has not shipped yet, is reported issue
 * by issue and nothing is written for it. An import at or before
 * LAST_SHIPPED_MIGRATION has run in production: it is frozen, so it is
 * neither regenerated nor checked. Workflow:
 * docs/round-4/SKILL-TAXONOMY-IMPORT.md.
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
  formatSkillTaxonomyImportIssues,
  parseSkillTaxonomyImport,
} from "../src/modules/skill-taxonomy/import/skill-taxonomy-import.schema";
import {
  deployOrderIssues,
  isShippedMigration,
  LAST_SHIPPED_MIGRATION,
} from "../src/modules/skill-taxonomy/import/skill-taxonomy-import-release";
import {
  buildSkillTaxonomyImportSql,
  describeSkillTaxonomyImport,
  SKILL_TAXONOMY_IMPORT_EXTENSION,
  SKILL_TAXONOMY_IMPORTS_DIR,
  skillTaxonomyImportFile,
  skillTaxonomyImportMigrationFile,
} from "../src/modules/skill-taxonomy/import/skill-taxonomy-import-sql";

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
      readFileSync(join(REPO_ROOT, skillTaxonomyImportFile(migration)), "utf8"),
    );
    const content = parseSkillTaxonomyImport(raw);
    const sql = buildSkillTaxonomyImportSql(content, migration);
    for (const line of describeSkillTaxonomyImport(content)) {
      process.stdout.write(`  ${line}\n`);
    }
    const unshipped = deployOrderIssues(content);
    return unshipped.length > 0 ? { errors: unshipped } : { sql };
  } catch (error) {
    if (error instanceof ZodError) {
      return { errors: formatSkillTaxonomyImportIssues(error) };
    }
    return { errors: [error instanceof Error ? error.message : String(error)] };
  }
}

function main(): void {
  const { values } = parseArgs({
    options: { check: { type: "boolean", default: false } },
    strict: true,
  });
  const dir = join(REPO_ROOT, SKILL_TAXONOMY_IMPORTS_DIR);
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((file) => file.endsWith(SKILL_TAXONOMY_IMPORT_EXTENSION))
        .sort()
    : [];
  if (files.length === 0) {
    process.stdout.write(
      `no content files in ${SKILL_TAXONOMY_IMPORTS_DIR}/\n`,
    );
    return;
  }

  let failed = false;
  for (const file of files) {
    const migration = basename(file, SKILL_TAXONOMY_IMPORT_EXTENSION);
    const target = skillTaxonomyImportMigrationFile(migration);
    process.stdout.write(`${skillTaxonomyImportFile(migration)}\n`);
    if (isShippedMigration(migration)) {
      process.stdout.write(
        `  frozen: shipped (LAST_SHIPPED_MIGRATION is ${LAST_SHIPPED_MIGRATION}); not regenerated\n`,
      );
      continue;
    }
    const result = generate(migration);
    if ("errors" in result) {
      failed = true;
      for (const line of result.errors) process.stderr.write(`  ✗ ${line}\n`);
      continue;
    }
    const path = join(REPO_ROOT, target);
    if (values.check) {
      const fresh = readCurrent(path) === result.sql;
      if (!fresh) failed = true;
      process.stdout.write(
        fresh
          ? `  ${target} is up to date\n`
          : `  ${target} is stale; run pnpm data:skill-taxonomy-import-sql\n`,
      );
      continue;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, result.sql);
    process.stdout.write(`  wrote ${target}\n`);
  }
  if (failed) process.exit(1);
}

main();
