import { SKILL_TAXONOMY_SEED, skillTaxonomyEtag } from "@shared";

import type { PrismaService } from "../../src/infra/prisma/prisma.service";
import type { TokenService } from "../../src/modules/auth/tokens/token.service";
import { LEVEL_SCALES_TAG } from "../../src/modules/skill-taxonomy/etag";
import { buildSkillTaxonomySeedSql } from "../../src/modules/skill-taxonomy/seed/skill-taxonomy-migration-sql";

// UX phase B3a: the ETag the read serves at a revision (with the level
// scales' tag).
export const skillsEtag = (revision: number): string =>
  skillTaxonomyEtag(revision, LEVEL_SCALES_TAG);

/**
 * Put the skills taxonomy back to exactly what the migration seeded. Suites
 * that edit the taxonomy call it before and after, so profile-validation
 * suites always meet the seed.
 *
 * The revision moves FORWARD (never back to 1): it is monotonic in
 * production, and each API instance caches the tree by revision, so a
 * rewound counter would let a cached tree from an earlier test pass for the
 * reseeded one. Returns the revision now current.
 */
export async function resetSkillTaxonomy(
  prisma: PrismaService,
): Promise<number> {
  const previous = await prisma.skillTaxonomyMeta.findUnique({
    where: { id: 1 },
  });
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
  const revision = (previous?.revision ?? 0) + 1;
  await prisma.skillTaxonomyMeta.update({
    where: { id: 1 },
    data: { revision },
  });
  return revision;
}

/** The seed's first section with the given level scale (null = no scale). */
export function seedSection(levels: "LANG" | "PRO" | null, nth = 0) {
  const sections = SKILL_TAXONOMY_SEED.groups.flatMap((group) =>
    group.sections
      .filter((section) => section.levels === levels)
      .map((section) => ({ ...section, groupId: group.id })),
  );
  const section = sections[nth];
  if (!section) throw new Error(`seed has no section #${nth} with ${levels}`);
  return section;
}

/** Wipes what taxonomy suites create; users last (FKs). */
export async function clearPeople(prisma: PrismaService): Promise<void> {
  await prisma.auditLog.deleteMany();
  await prisma.role.deleteMany();
  await prisma.project.deleteMany();
  await prisma.producerProfile.deleteMany();
  await prisma.talentProfile.deleteMany();
  await prisma.refreshToken.deleteMany();
  await prisma.user.deleteMany();
}

export interface TaxonomyActors {
  admin(): Promise<{ userId: string; token: string }>;
  talent(data?: {
    skills?: string[];
    skillsDetailed?: { skill: string; level?: string }[];
  }): Promise<{ userId: string; talentId: string; token: string }>;
  role(data: {
    requiredSkills?: string[];
    preferredSkills?: string[];
  }): Promise<{ roleId: string }>;
}

/** Minimal rows for taxonomy suites; phones from `phonePrefix` + a counter. */
export function taxonomyActors(
  prisma: PrismaService,
  tokens: TokenService,
  phonePrefix: string,
): TaxonomyActors {
  let seq = 0;
  const phone = () => `${phonePrefix}${String(++seq).padStart(5, "0")}`;

  return {
    async admin() {
      const user = await prisma.user.create({
        data: {
          phone: phone(),
          email: `admin${seq}@onset.test`,
          role: "ADMIN",
          roleConfirmedAt: new Date(),
          locale: "en",
        },
      });
      const pair = await tokens.issuePair({ userId: user.id, role: "ADMIN" });
      return { userId: user.id, token: pair.accessToken };
    },

    async talent(data = {}) {
      const user = await prisma.user.create({
        data: {
          phone: phone(),
          role: "TALENT",
          roleConfirmedAt: new Date(),
          locale: "ar",
        },
      });
      const skillsDetailed = data.skillsDetailed ?? [];
      const talent = await prisma.talentProfile.create({
        data: {
          userId: user.id,
          displayName: `Talent ${seq}`,
          dob: new Date("1995-05-05T00:00:00.000Z"),
          gender: "FEMALE",
          city: "Cairo",
          governorate: "Cairo",
          categories: ["ACTOR"],
          languages: [],
          dialects: [],
          skills: data.skills ?? skillsDetailed.map((pick) => pick.skill),
          skillsDetailed,
        },
      });
      const pair = await tokens.issuePair({ userId: user.id, role: "TALENT" });
      return { userId: user.id, talentId: talent.id, token: pair.accessToken };
    },

    async role(data) {
      const user = await prisma.user.create({
        data: { phone: phone(), role: "PRODUCER", roleConfirmedAt: new Date() },
      });
      const producer = await prisma.producerProfile.create({
        data: {
          userId: user.id,
          companyName: `Studio ${seq}`,
          companyType: "PRODUCTION_HOUSE",
          city: "Cairo",
          governorate: "Cairo",
          verified: true,
        },
      });
      const project = await prisma.project.create({
        data: {
          producerId: producer.id,
          title: "Cairo Nights",
          type: "FILM",
          description: "A long enough description to satisfy the schema.",
          city: "Cairo",
          governorate: "Cairo",
          status: "PUBLISHED",
        },
      });
      const role = await prisma.role.create({
        data: {
          projectId: project.id,
          title: "Role",
          category: "ACTOR",
          requiredSkills: data.requiredSkills ?? [],
          preferredSkills: data.preferredSkills ?? [],
          dialects: [],
          payStatus: "UNPAID",
          description: "A role description long enough.",
        },
      });
      return { roleId: role.id };
    },
  };
}
