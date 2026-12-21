// =============================================================================
// Round 4 set 3 (B2) — the skills content import migration, generated from
// test/fixtures/skill-taxonomy-import.fixture.json and run against the seeded
// taxonomy: the tree it writes, the revision it bumps once, and a second run
// that changes nothing. What it does to talents, roles, applications and
// approvals: skill-taxonomy-import-people.spec.ts.
// =============================================================================
import request from "supertest";

import { SkillTaxonomyView } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { importedSkillId } from "../../src/modules/skill-taxonomy/import/skill-taxonomy-import-data.sql";
import {
  clearPeople,
  resetSkillTaxonomy,
  skillsEtag,
  taxonomyActors,
  type TaxonomyActors,
} from "../helpers/skill-taxonomy";
import {
  AUTO,
  IMPORT_SQL,
  seedImportPeople,
  STAGE_COMBAT,
} from "../helpers/skill-taxonomy-import";
import { createTestApp, type TestApp } from "../helpers/test-app";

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

  const GYM = "جيم"; // left out by the fixture
  const MMA = "فنون قتالية مختلطة"; // archived by the fixture
  const VOICE_OVER = "تعليق صوتي"; // live since set 3, left out by the fixture

  it("upserts the tree, archives what the file leaves out and bumps the revision once", async () => {
    // Archived before the import: one the file leaves out, one it archives.
    const archivedEarlier = new Date("2026-11-01T10:00:00.000Z");
    await prisma.skill.updateMany({
      where: { value: { in: [GYM, MMA] } },
      data: { archivedAt: archivedEarlier },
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
    const combat = await skill(STAGE_COMBAT);
    expect(combat.archivedAt).not.toBeNull();
    expect(combat.sectionId).toBe("sks_perform_0");
    expect(combat.position).toBeGreaterThanOrEqual(3);
    // Already archived: keeps its original stamp, left out or archived.
    expect((await skill(GYM)).archivedAt).toEqual(archivedEarlier);
    expect((await skill(MMA)).archivedAt).toEqual(archivedEarlier);
    // The file is the whole taxonomy: a live voice skill it omits is
    // archived again (the fixture keeps دبلجة, not تعليق صوتي).
    expect((await skill(VOICE_OVER)).archivedAt).not.toBeNull();
  });

  it("serves the imported tree, new scales included, on the next read", async () => {
    await request(ctx.app.getHttpServer())
      .get("/v1/taxonomy/skills")
      .expect(200);
    await runImport();

    const res = await request(ctx.app.getHttpServer())
      .get("/v1/taxonomy/skills")
      .set("If-None-Match", skillsEtag(base))
      .expect(200);

    expect(res.headers.etag).toBe(skillsEtag(base + 1));
    const view = SkillTaxonomyView.parse(res.body);
    const scales = view.groups.flatMap((g) => g.sections.map((s) => s.levels));
    expect(scales).toEqual(expect.arrayContaining(["BACKGROUND", "LICENCE"]));
    expect(view.levelScales.map((s) => s.key)).toContain("BACKGROUND");
  });

  it("changes nothing the second time, revision included", async () => {
    await seedImportPeople(prisma, actors);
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
          completeness: true,
          updatedAt: true,
        },
      }),
      roles: await prisma.role.findMany({
        orderBy: { id: "asc" },
        select: { id: true, requiredSkills: true, preferredSkills: true },
      }),
      projects: await prisma.project.findMany({
        orderBy: { id: "asc" },
        select: { id: true, approvedSnapshot: true, updatedAt: true },
      }),
      applications: await prisma.application.findMany({
        orderBy: { id: "asc" },
        select: {
          id: true,
          requiredSkillHits: true,
          preferredSkillHits: true,
          updatedAt: true,
        },
      }),
    });
    const first = await snapshot();

    await runImport();

    expect(await snapshot()).toEqual(first);
    expect(await revision()).toBe(base + 1);
  });
});
