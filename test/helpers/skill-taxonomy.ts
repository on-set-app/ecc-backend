import { SKILL_TAXONOMY_SEED } from "@shared";

import type { PrismaService } from "../../src/infra/prisma/prisma.service";
import { buildSkillTaxonomySeedSql } from "../../src/modules/skill-taxonomy/seed/skill-taxonomy-migration-sql";

/**
 * Put the skills taxonomy back to exactly what the migration seeded
 * (revision 1). Suites that edit the taxonomy call it before and after, so
 * profile-validation suites always meet the seed.
 */
export async function resetSkillTaxonomy(prisma: PrismaService): Promise<void> {
  await prisma.$transaction([
    prisma.skill.deleteMany(),
    prisma.skillSection.deleteMany(),
    prisma.skillGroup.deleteMany(),
    prisma.skillTaxonomyMeta.deleteMany(),
  ]);
  const statements = buildSkillTaxonomySeedSql(SKILL_TAXONOMY_SEED)
    .split(/;\n\n/)
    .map((statement) => statement.replace(/;$/, ""));
  for (const statement of statements) {
    await prisma.$executeRawUnsafe(statement);
  }
}
