// =============================================================================
// Round 4 set 3 (B2) — what the skills content import migration does to the
// rows that store skill values: talents (skills, skillsDetailed and the
// completeness score), roles, live applications' sort keys and the approved
// snapshots a re-review diffs against. The tree it writes:
// skill-taxonomy-import.spec.ts.
// =============================================================================
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import {
  diffAgainstSnapshot,
  parseApprovedSnapshot,
} from "../../src/modules/project/project-review-diff";
import {
  clearPeople,
  resetSkillTaxonomy,
  taxonomyActors,
  type TaxonomyActors,
} from "../helpers/skill-taxonomy";
import {
  DIVE,
  FAMILIAR,
  FLUENT,
  IMPORT_SQL,
  LICENSED,
  MANUAL,
  PRO_ADVANCED,
  PRO_TOP,
  QUALIFIED,
  SCORE,
  seedImportPeople,
  STAGE_COMBAT,
  STUNTS,
  SWIM,
  WORKED_IN_IT,
} from "../helpers/skill-taxonomy-import";
import { createTestApp, type TestApp } from "../helpers/test-app";

describe("integration — skills content import: talents, roles, approvals", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let actors: TaxonomyActors;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    actors = taxonomyActors(prisma, ctx.app.get(TokenService), "+2010964");
  });

  afterAll(async () => {
    await clearPeople(prisma);
    await resetSkillTaxonomy(prisma);
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    await clearPeople(prisma);
    await resetSkillTaxonomy(prisma);
  });

  const runImport = () => prisma.$executeRawUnsafe(IMPORT_SQL);
  const talentRow = (id: string) =>
    prisma.talentProfile.findUniqueOrThrow({
      where: { id },
      select: { skills: true, skillsDetailed: true },
    });
  const roleRow = (id: string) =>
    prisma.role.findUniqueOrThrow({
      where: { id },
      select: { requiredSkills: true, preferredSkills: true },
    });
  const applicationRow = (id: string) =>
    prisma.application.findUniqueOrThrow({
      where: { id },
      select: {
        requiredSkillHits: true,
        preferredSkillHits: true,
        updatedAt: true,
      },
    });

  it("rewrites merged values on talents and roles, de-duplicated, and re-scores live applications", async () => {
    const people = await seedImportPeople(prisma, actors);
    const live = await applicationRow(people.live.id);
    const closed = await applicationRow(people.closed.id);

    await runImport();

    expect(await talentRow(people.driver.talentId)).toEqual({
      skills: [MANUAL, SWIM],
      skillsDetailed: [{ skill: MANUAL }, { skill: SWIM, level: PRO_ADVANCED }],
    });
    // The surviving pick has no level: the merged part's (on LICENCE) wins.
    expect(await talentRow(people.merger.talentId)).toEqual({
      skills: [MANUAL],
      skillsDetailed: [{ skill: MANUAL, level: LICENSED }],
    });
    expect(await talentRow(people.odd.talentId)).toEqual({
      skills: [MANUAL],
      skillsDetailed: {},
    });
    // Required wins over preferred.
    expect(await roleRow(people.both.roleId)).toEqual({
      requiredSkills: [MANUAL, SWIM],
      preferredSkills: [],
    });
    expect(await roleRow(people.merged.roleId)).toEqual({
      requiredSkills: [MANUAL],
      preferredSkills: [DIVE],
    });
    expect(await roleRow(people.untouched.roleId)).toEqual({
      requiredSkills: [SWIM],
      preferredSkills: [],
    });
    const liveAfter = await applicationRow(people.live.id);
    expect(liveAfter).toMatchObject({
      requiredSkillHits: 2,
      preferredSkillHits: 0,
    });
    expect(liveAfter.updatedAt.getTime()).toBeGreaterThan(
      live.updatedAt.getTime(),
    );
    // Closed: not re-scored, not touched.
    expect(await applicationRow(people.closed.id)).toEqual(closed);
  });

  it("gives a merged pick the surviving skill's level when on its scale, else the first merged level that is", async () => {
    // STAGE_COMBAT merges into STUNTS, which the fixture puts on BACKGROUND.
    const talent = (
      picks: { skill: string; level?: string }[],
    ): Promise<{ talentId: string }> =>
      actors.talent({ skillsDetailed: picks });
    const ownWins = await talent([
      { skill: STAGE_COMBAT, level: PRO_ADVANCED },
      { skill: STUNTS, level: QUALIFIED },
    ]);
    const ownWinsOverEarlier = await talent([
      { skill: STAGE_COMBAT, level: FAMILIAR },
      { skill: STUNTS, level: QUALIFIED },
    ]);
    const ownOffScale = await talent([
      { skill: STUNTS, level: PRO_ADVANCED },
      { skill: STAGE_COMBAT, level: WORKED_IN_IT },
    ]);
    const noneOnScale = await talent([
      { skill: STAGE_COMBAT, level: PRO_TOP },
      { skill: STUNTS },
    ]);

    await runImport();

    const picks = async ({ talentId }: { talentId: string }) =>
      (await talentRow(talentId)).skillsDetailed;
    expect(await picks(ownWins)).toEqual([{ skill: STUNTS, level: QUALIFIED }]);
    expect(await picks(ownWinsOverEarlier)).toEqual([
      { skill: STUNTS, level: QUALIFIED },
    ]);
    expect(await picks(ownOffScale)).toEqual([
      { skill: STUNTS, level: WORKED_IN_IT },
    ]);
    expect(await picks(noneOnScale)).toEqual([{ skill: STUNTS }]);
  });

  it("takes the skills item off the stored completeness of a talent whose skills drop below it", async () => {
    const people = await seedImportPeople(prisma, actors);

    await runImport();

    const completeness = async ({ talentId }: { talentId: string }) =>
      (
        await prisma.talentProfile.findUniqueOrThrow({
          where: { id: talentId },
        })
      ).completeness;
    // 3 skills → 2: the item (10 points) is no longer filled.
    expect(await completeness(people.driver)).toBe(SCORE.driver - 10);
    // 2 → 1: it never was.
    expect(await completeness(people.merger)).toBe(SCORE.merger);
    // 4 → 3: it still is.
    expect(await completeness(people.keeper)).toBe(SCORE.keeper);
  });

  it("rewrites approved snapshots the same way, so a re-review shows no phantom change", async () => {
    const people = await seedImportPeople(prisma, actors);
    const project = (id: string) =>
      prisma.project.findUniqueOrThrow({
        where: { id },
        include: { roles: true },
      });
    const before = await project(people.approved);
    const untouched = await project(people.approvedUntouched);

    await runImport();

    const after = await project(people.approved);
    const snapshot = parseApprovedSnapshot(after.approvedSnapshot);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.roles[people.both.roleId]).toMatchObject({
      requiredSkills: `${MANUAL}, ${SWIM}`,
    });
    // The removed role's lists, de-duplicated; required wins over preferred.
    expect(snapshot!.roles.gone).toEqual({
      title: "Gone",
      requiredSkills: MANUAL,
      preferredSkills: DIVE,
    });
    expect(diffAgainstSnapshot(snapshot!, after)).toEqual([
      { field: "roles[Gone]", before: "present", after: "removed" },
    ]);
    // The review queue's order is not the import's to change.
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(await project(people.approvedUntouched)).toEqual(untouched);
  });

  it("clears stored levels that leave their skill's scale and keeps the rest", async () => {
    const { stunt } = await seedImportPeople(prisma, actors);

    await runImport();

    expect(await talentRow(stunt.talentId)).toEqual({
      skills: [STUNTS, "بوكس", "إنجليزي", "رقص"],
      skillsDetailed: [
        { skill: STUNTS },
        { skill: "بوكس", level: PRO_ADVANCED },
        { skill: "إنجليزي", level: FLUENT },
        // Legacy free text is not the taxonomy's to judge.
        { skill: "رقص", level: PRO_ADVANCED },
      ],
    });
  });

  it("leaves rows holding no old value alone", async () => {
    const people = await seedImportPeople(prisma, actors);
    const stunt = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: people.stunt.talentId },
    });

    await runImport();

    // The level clear touches skillsDetailed only; skills and score stay.
    expect(
      await prisma.talentProfile.findUniqueOrThrow({
        where: { id: people.stunt.talentId },
      }),
    ).toMatchObject({ skills: stunt.skills, completeness: stunt.completeness });
  });
});
