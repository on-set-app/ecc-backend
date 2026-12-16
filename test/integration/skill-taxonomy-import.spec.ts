// =============================================================================
// Round 4 set 3 (B2) — the skills content import migration, generated from
// test/fixtures/skill-taxonomy-import.fixture.json and run against the seeded
// taxonomy twice: the first run upserts the tree, archives what the file
// leaves out, rewrites merged values, clears off-scale levels, re-scores live
// applications and bumps the revision once; the second run changes nothing.
// =============================================================================
import request from "supertest";

import { SkillTaxonomyView } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { importedSkillId } from "../../src/modules/skill-taxonomy/import/skill-taxonomy-import-data.sql";
import { buildSkillTaxonomyImportSql } from "../../src/modules/skill-taxonomy/import/skill-taxonomy-import-sql";
import { parseSkillTaxonomyImport } from "../../src/modules/skill-taxonomy/import/skill-taxonomy-import.schema";
import fixture from "../fixtures/skill-taxonomy-import.fixture.json";
import {
  clearPeople,
  resetSkillTaxonomy,
  taxonomyActors,
  type TaxonomyActors,
} from "../helpers/skill-taxonomy";
import { createTestApp, type TestApp } from "../helpers/test-app";

const IMPORT_SQL = buildSkillTaxonomyImportSql(
  parseSkillTaxonomyImport(fixture),
  "20261220120000_fixture_import",
);

const AUTO = "سيارة أوتوماتيك"; // merged into MANUAL by the fixture
const MANUAL = "سيارة مانيوال";
const SWIM = "سباحة";
const DIVE = "غطس";
const LICENSED = "معايا رخصة";
const PRO_ADVANCED = "متقدم";
const PRO_TOP = "احترافي";
const FLUENT = "بطلاقة";

describe("integration — skills content import migration", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let actors: TaxonomyActors;
  let base: number;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    actors = taxonomyActors(prisma, ctx.app.get(TokenService), "+2010965");
  });

  afterAll(async () => {
    await clearPeople(prisma);
    await resetSkillTaxonomy(prisma);
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    await clearPeople(prisma);
    base = await resetSkillTaxonomy(prisma);
  });

  const runImport = () => prisma.$executeRawUnsafe(IMPORT_SQL);
  const revision = async () =>
    (await prisma.skillTaxonomyMeta.findUniqueOrThrow({ where: { id: 1 } }))
      .revision;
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

  /** Talents and roles holding every case the import rewrites or clears. */
  async function seedPeople() {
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
    const stunt = await actors.talent({
      skills: ["Stunts", "بوكس", "إنجليزي", "رقص"],
      skillsDetailed: [
        { skill: "Stunts", level: PRO_TOP },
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
    const both = await actors.role({
      requiredSkills: [AUTO, SWIM],
      preferredSkills: [MANUAL],
    });
    const merged = await actors.role({
      requiredSkills: [AUTO, MANUAL],
      preferredSkills: [DIVE],
    });
    const untouched = await actors.role({ requiredSkills: [SWIM] });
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
      stunt,
      odd,
      both,
      merged,
      untouched,
      live,
      closed,
    };
  }

  it("upserts the tree, archives what the file leaves out and bumps the revision once", async () => {
    const voiceOver = await prisma.skill.findUniqueOrThrow({
      where: { value: "تعليق صوتي" },
    });

    await runImport();

    expect(await revision()).toBe(base + 1);
    const groups = await prisma.skillGroup.findMany({
      orderBy: { position: "asc" },
    });
    expect(
      groups.map((g) => [g.slug, g.position, g.archivedAt !== null]),
    ).toEqual([
      ["perform", 0, false],
      ["background", 1, false],
      ["drive", 2, false],
      ["sport", 3, false],
      ["talk", 4, true],
      ["move", 5, true],
      ["music", 6, true],
      ["work", 7, true],
      ["school", 8, true],
    ]);
    expect(groups[0]).toMatchObject({
      id: "skg_perform",
      nameEn: "Acting & performance",
    });
    expect(groups[1]).toMatchObject({
      id: "skg_background",
      audience: "ADULTS",
    });

    const sections = await prisma.skillSection.findMany({
      where: { groupId: "skg_sport" },
      orderBy: { position: "asc" },
    });
    // sks_sport_2 lost every skill to sks_sport_combat, so it is gone; 0 and
    // 3 keep archived skills and move after the file's sections.
    expect(sections.map((s) => s.id)).toEqual([
      "sks_sport_1",
      "sks_sport_combat",
      "sks_sport_0",
      "sks_sport_3",
    ]);
    expect(
      await prisma.skillSection.findUniqueOrThrow({
        where: { id: "sks_drive_0" },
      }),
    ).toMatchObject({ levels: "LICENCE" });

    const skill = (value: string) =>
      prisma.skill.findUniqueOrThrow({ where: { value } });
    expect(await skill("دبلجة")).toMatchObject({
      archivedAt: null,
      sectionId: "sks_perform_voice",
      position: 0,
    });
    expect(await skill("أداء صوتي للألعاب")).toMatchObject({
      id: importedSkillId("أداء صوتي للألعاب"),
      sectionId: "sks_perform_voice",
      archivedAt: null,
    });
    expect(await skill("Stunts")).toMatchObject({
      sectionId: "sks_background_trades",
      labelEn: "Stunt work",
      archivedAt: null,
    });
    expect((await skill(AUTO)).archivedAt).not.toBeNull();
    expect((await skill("فنون قتالية مختلطة")).archivedAt).not.toBeNull();
    const combat = await skill("قتال مسرحي");
    expect(combat.archivedAt).not.toBeNull();
    expect(combat.sectionId).toBe("sks_perform_0");
    expect(combat.position).toBeGreaterThanOrEqual(3);
    // Already archived: keeps its original stamp.
    expect((await skill("تعليق صوتي")).archivedAt).toEqual(
      voiceOver.archivedAt,
    );
  });

  it("serves the imported tree, new scales included, on the next read", async () => {
    await request(ctx.app.getHttpServer())
      .get("/v1/taxonomy/skills")
      .expect(200);
    await runImport();

    const res = await request(ctx.app.getHttpServer())
      .get("/v1/taxonomy/skills")
      .set("If-None-Match", `"skills-r${base}"`)
      .expect(200);

    expect(res.headers.etag).toBe(`"skills-r${base + 1}"`);
    const view = SkillTaxonomyView.parse(res.body);
    const scales = view.groups.flatMap((g) => g.sections.map((s) => s.levels));
    expect(scales).toEqual(expect.arrayContaining(["BACKGROUND", "LICENCE"]));
    expect(view.levelScales.map((s) => s.key)).toContain("BACKGROUND");
  });

  it("rewrites merged values on talents and roles, de-duplicated, and re-scores live applications", async () => {
    const people = await seedPeople();

    await runImport();

    expect(await talentRow(people.driver.talentId)).toEqual({
      skills: [MANUAL, SWIM],
      skillsDetailed: [{ skill: MANUAL }, { skill: SWIM, level: PRO_ADVANCED }],
    });
    // The merged pick keeps the level one of its parts had (now on LICENCE).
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
    const application = (id: string) =>
      prisma.application.findUniqueOrThrow({
        where: { id },
        select: { requiredSkillHits: true, preferredSkillHits: true },
      });
    expect(await application(people.live.id)).toEqual({
      requiredSkillHits: 2,
      preferredSkillHits: 0,
    });
    expect(await application(people.closed.id)).toEqual({
      requiredSkillHits: 2,
      preferredSkillHits: 0,
    });
  });

  it("clears stored levels that leave their skill's scale and keeps the rest", async () => {
    const { stunt } = await seedPeople();

    await runImport();

    expect(await talentRow(stunt.talentId)).toEqual({
      skills: ["Stunts", "بوكس", "إنجليزي", "رقص"],
      skillsDetailed: [
        { skill: "Stunts" },
        { skill: "بوكس", level: PRO_ADVANCED },
        { skill: "إنجليزي", level: FLUENT },
        // Legacy free text is not the taxonomy's to judge.
        { skill: "رقص", level: PRO_ADVANCED },
      ],
    });
  });

  it("changes nothing the second time, revision included", async () => {
    await seedPeople();
    await runImport();
    const snapshot = async () => ({
      meta: await prisma.skillTaxonomyMeta.findMany(),
      groups: await prisma.skillGroup.findMany({ orderBy: { id: "asc" } }),
      sections: await prisma.skillSection.findMany({ orderBy: { id: "asc" } }),
      skills: await prisma.skill.findMany({ orderBy: { id: "asc" } }),
      talents: await prisma.talentProfile.findMany({
        orderBy: { id: "asc" },
        select: {
          id: true,
          skills: true,
          skillsDetailed: true,
          updatedAt: true,
        },
      }),
      roles: await prisma.role.findMany({
        orderBy: { id: "asc" },
        select: { id: true, requiredSkills: true, preferredSkills: true },
      }),
      applications: await prisma.application.findMany({
        orderBy: { id: "asc" },
        select: { id: true, requiredSkillHits: true, preferredSkillHits: true },
      }),
    });
    const first = await snapshot();

    await runImport();

    expect(await snapshot()).toEqual(first);
    expect(await revision()).toBe(base + 1);
  });
});
