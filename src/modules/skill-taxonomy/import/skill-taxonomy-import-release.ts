import type { SkillLevelScale } from "@shared";

import { SKILL_LEVEL_SCALES_MIGRATION } from "./skill-taxonomy-import-sql";
import type { SkillTaxonomyImport } from "./skill-taxonomy-import.schema";

// =============================================================================
// What has shipped, and the two rules that follow from it. Merging to main
// deploys (.github/workflows/deploy.yml): the migrate job runs first, and the
// old revision keeps serving traffic until the new one passes its health gate.
//
//   frozen        An import at or before LAST_SHIPPED_MIGRATION has run in
//                 production, and Prisma refuses an applied migration whose
//                 file changed. The generator never rewrites it and the spec
//                 never compares it with today's generator.
//   deploy order  The old revision's Prisma client can't read an enum value
//                 it doesn't know. An import may use a level scale only once
//                 the migration that added the scale's enum value has shipped
//                 in an EARLIER deploy.
// Workflow: docs/round-4/SKILL-TAXONOMY-IMPORT.md.
// =============================================================================

export const SKILL_TAXONOMY_IMPORT_RELEASE_FILE =
  "src/modules/skill-taxonomy/import/skill-taxonomy-import-release.ts";

/**
 * The newest prisma/migrations folder that has run in production: the newest
 * one on main. Move it forward after a deploy, or in a content PR once main
 * holds what the content needs (never past a folder that is not on main).
 */
export const LAST_SHIPPED_MIGRATION = "20261216200000_referral_program";

/** UX phase B3a: the migration that added the STUNT and ACCENT scales. */
export const UX_B3A_LEVEL_SCALES_MIGRATION =
  "20261221120000_ux_b3a_value_lists";

/** Level scales added after the taxonomy, by the migration that added each. */
export const SKILL_LEVEL_SCALE_MIGRATIONS: Readonly<
  Partial<Record<SkillLevelScale, string>>
> = {
  BACKGROUND: SKILL_LEVEL_SCALES_MIGRATION,
  LICENCE: SKILL_LEVEL_SCALES_MIGRATION,
  // UX phase B3a.
  STUNT: UX_B3A_LEVEL_SCALES_MIGRATION,
  ACCENT: UX_B3A_LEVEL_SCALES_MIGRATION,
};

/** Has this migration folder run in production? (Folder names sort by time.) */
export function isShippedMigration(
  migration: string,
  lastShipped: string = LAST_SHIPPED_MIGRATION,
): boolean {
  return migration <= lastShipped;
}

/**
 * Why the content can't ship yet: it uses a level scale whose enum value is
 * not in production, so the old revision would fail to read the taxonomy
 * while the deploy rolls out. Empty when it may ship.
 */
export function deployOrderIssues(
  content: SkillTaxonomyImport,
  lastShipped: string = LAST_SHIPPED_MIGRATION,
): string[] {
  const sectionsByScale = new Map<SkillLevelScale, string[]>();
  for (const group of content.groups) {
    for (const section of group.sections) {
      const added = section.levels
        ? SKILL_LEVEL_SCALE_MIGRATIONS[section.levels]
        : undefined;
      if (!section.levels || !added || isShippedMigration(added, lastShipped)) {
        continue;
      }
      const ids = sectionsByScale.get(section.levels) ?? [];
      sectionsByScale.set(section.levels, [...ids, section.id]);
    }
  }
  return [...sectionsByScale].map(
    ([scale, ids]) =>
      `${scale} (${ids.join(", ")}) comes from ${SKILL_LEVEL_SCALE_MIGRATIONS[scale]}, ` +
      `which has not shipped (LAST_SHIPPED_MIGRATION is ${lastShipped}): ` +
      `the running revision could not read it. Ship that migration in an ` +
      `earlier deploy, then move LAST_SHIPPED_MIGRATION ` +
      `(${SKILL_TAXONOMY_IMPORT_RELEASE_FILE}) up to it.`,
  );
}
