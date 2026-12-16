import type { Prisma } from "@prisma/client";

import type { PrismaService } from "../../src/infra/prisma/prisma.service";
import { buildApprovedSnapshot } from "../../src/modules/project/project-review-diff";
import { buildSkillTaxonomyImportSql } from "../../src/modules/skill-taxonomy/import/skill-taxonomy-import-sql";
import { parseSkillTaxonomyImport } from "../../src/modules/skill-taxonomy/import/skill-taxonomy-import.schema";
import fixture from "../fixtures/skill-taxonomy-import.fixture.json";

import type { TaxonomyActors } from "./skill-taxonomy";

// =============================================================================
// The skills content import migration generated from the test fixture, and
// the talents, roles, applications and approvals it rewrites. Shared by the
// skill-taxonomy-import*.spec.ts integration suites.
// =============================================================================

export const IMPORT_SQL = buildSkillTaxonomyImportSql(
  parseSkillTaxonomyImport(fixture),
  "20261220120000_fixture_import",
);

export const AUTO = "سيارة أوتوماتيك"; // merged into MANUAL by the fixture
export const MANUAL = "سيارة مانيوال"; // LICENCE
export const STAGE_COMBAT = "قتال مسرحي"; // merged into STUNTS by the fixture
export const STUNTS = "Stunts"; // BACKGROUND
export const SWIM = "سباحة";
export const DIVE = "غطس";
export const LICENSED = "معايا رخصة";
export const QUALIFIED = "مؤهل";
export const WORKED_IN_IT = "اشتغلت فيه";
export const FAMILIAR = "على دراية";
export const PRO_ADVANCED = "متقدم";
export const PRO_TOP = "احترافي";
export const FLUENT = "بطلاقة";

/** Stored completeness scores the import adjusts or leaves alone. */
export const SCORE = { driver: 40, merger: 50, keeper: 60 } as const;

/** Store an approval of the role's project, as the admin path does. */
export async function approveProjectOf(
  prisma: PrismaService,
  roleId: string,
  extraRoles: Record<string, Record<string, string | null>> = {},
): Promise<string> {
  const { projectId } = await prisma.role.findUniqueOrThrow({
    where: { id: roleId },
    select: { projectId: true },
  });
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    include: { roles: true },
  });
  const snapshot = buildApprovedSnapshot(project, new Date());
  await prisma.project.update({
    where: { id: projectId },
    data: {
      approvedSnapshot: {
        ...snapshot,
        roles: { ...snapshot.roles, ...extraRoles },
      } as unknown as Prisma.InputJsonValue,
    },
  });
  return projectId;
}

/** Talents, roles, applications and approvals holding every rewritten case. */
export async function seedImportPeople(
  prisma: PrismaService,
  actors: TaxonomyActors,
) {
  const driver = await actors.talent({
    skills: [AUTO, MANUAL, SWIM],
    skillsDetailed: [
      { skill: AUTO },
      { skill: MANUAL },
      { skill: SWIM, level: PRO_ADVANCED },
    ],
  });
  const merger = await actors.talent({
    skillsDetailed: [{ skill: MANUAL }, { skill: AUTO, level: LICENSED }],
  });
  const keeper = await actors.talent({
    skills: [AUTO, MANUAL, SWIM, DIVE],
  });
  const stunt = await actors.talent({
    skills: [STUNTS, "بوكس", "إنجليزي", "رقص"],
    skillsDetailed: [
      { skill: STUNTS, level: PRO_TOP },
      { skill: "بوكس", level: PRO_ADVANCED },
      { skill: "إنجليزي", level: FLUENT },
      { skill: "رقص", level: PRO_ADVANCED },
    ],
  });
  const odd = await actors.talent({ skills: [AUTO] });
  await prisma.talentProfile.update({
    where: { id: odd.talentId },
    data: { skillsDetailed: {} },
  });
  for (const [talent, completeness] of [
    [driver, SCORE.driver],
    [merger, SCORE.merger],
    [keeper, SCORE.keeper],
  ] as const) {
    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: { completeness },
    });
  }

  const both = await actors.role({
    requiredSkills: [AUTO, SWIM],
    preferredSkills: [MANUAL],
  });
  const merged = await actors.role({
    requiredSkills: [AUTO, MANUAL],
    preferredSkills: [DIVE],
  });
  const untouched = await actors.role({ requiredSkills: [SWIM] });
  const approved = await approveProjectOf(prisma, both.roleId, {
    // A role removed since the approval still shows in the re-review.
    gone: {
      title: "Gone",
      requiredSkills: `${MANUAL}, ${AUTO}`,
      preferredSkills: `${AUTO}, ${DIVE}`,
    },
  });
  const approvedUntouched = await approveProjectOf(prisma, untouched.roleId);

  const live = await prisma.application.create({
    data: {
      roleId: both.roleId,
      talentId: driver.talentId,
      selectedMediaIds: [],
      status: "SUBMITTED",
      requiredSkillHits: 2,
      preferredSkillHits: 1,
    },
  });
  const closed = await prisma.application.create({
    data: {
      roleId: merged.roleId,
      talentId: driver.talentId,
      selectedMediaIds: [],
      status: "REJECTED",
      requiredSkillHits: 2,
      preferredSkillHits: 0,
    },
  });
  return {
    driver,
    merger,
    keeper,
    stunt,
    odd,
    both,
    merged,
    untouched,
    approved,
    approvedUntouched,
    live,
    closed,
  };
}
