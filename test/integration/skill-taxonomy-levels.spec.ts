// =============================================================================
// Round 3 — stored proficiency levels follow the taxonomy: a section's new
// level scale, or a skill moved into a section with another scale, strips
// the levels that left the scale from TalentProfile.skillsDetailed, in the
// same transaction. Plus the usage counts the admin warns with.
// =============================================================================
import request from "supertest";

import { SKILL_LEVELS } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import {
  clearPeople,
  resetSkillTaxonomy,
  seedSection,
  taxonomyActors,
  type TaxonomyActors,
} from "../helpers/skill-taxonomy";
import { createTestApp, type TestApp } from "../helpers/test-app";

const BASE = "/v1/admin/skill-taxonomy";
const FLUENT = SKILL_LEVELS.LANG.ar[2]!;
const PROFESSIONAL = SKILL_LEVELS.PRO.ar[2]!;

describe("integration — skills taxonomy level stripping and usage", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let actors: TaxonomyActors;
  let token: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    actors = taxonomyActors(prisma, ctx.app.get(TokenService), "+2010967");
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
    token = (await actors.admin()).token;
  });

  const as = (method: "get" | "patch", path: string) =>
    request(ctx.app.getHttpServer())
      [method](`${BASE}${path}`)
      .set("Authorization", `Bearer ${token}`);
  const picksOf = async (talentId: string) =>
    await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talentId },
      select: { skills: true, skillsDetailed: true },
    });

  const lang = seedSection("LANG");
  const pro = seedSection("PRO");
  const otherPro = seedSection("PRO", 1);
  const plain = seedSection(null);
  const language = lang.skills[0]!;
  const sport = otherPro.skills[0]!;

  it("strips levels that leave a section's new scale, keeping order and other picks", async () => {
    const talent = await actors.talent({
      skillsDetailed: [
        { skill: sport.value, level: PROFESSIONAL },
        { skill: language.value, level: FLUENT },
        { skill: plain.skills[0]!.value },
      ],
    });
    const untouched = await actors.talent({
      skillsDetailed: [{ skill: sport.value, level: PROFESSIONAL }],
    });
    // Bad legacy data must not break the sweep.
    const odd = await actors.talent({ skills: [language.value] });
    await prisma.talentProfile.update({
      where: { id: odd.talentId },
      data: { skillsDetailed: {} },
    });

    await as("patch", `/sections/${lang.id}`)
      .send({ levels: "PRO" })
      .expect(200);

    const after = await picksOf(talent.talentId);
    expect(after.skillsDetailed).toEqual([
      { skill: sport.value, level: PROFESSIONAL },
      { skill: language.value },
      { skill: plain.skills[0]!.value },
    ]);
    expect(after.skills).toEqual([
      sport.value,
      language.value,
      plain.skills[0]!.value,
    ]);
    expect((await picksOf(untouched.talentId)).skillsDetailed).toEqual([
      { skill: sport.value, level: PROFESSIONAL },
    ]);
    expect((await picksOf(odd.talentId)).skillsDetailed).toEqual({});
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "admin.skill_section_update" },
    });
    expect(audit.params).toMatchObject({
      before: { levels: "LANG" },
      after: { levels: "PRO" },
      levelsStripped: 1,
    });
  });

  it("strips every level of the section when its scale is removed, and none when it is unchanged", async () => {
    const talent = await actors.talent({
      skillsDetailed: [{ skill: language.value, level: FLUENT }],
    });

    await as("patch", `/sections/${lang.id}`)
      .send({ levels: "LANG" })
      .expect(200);
    expect((await picksOf(talent.talentId)).skillsDetailed).toEqual([
      { skill: language.value, level: FLUENT },
    ]);

    await as("patch", `/sections/${lang.id}`)
      .send({ levels: null })
      .expect(200);
    expect((await picksOf(talent.talentId)).skillsDetailed).toEqual([
      { skill: language.value },
    ]);
  });

  it("keeps a level across a move within the same scale and strips it across scales", async () => {
    const talent = await actors.talent({
      skillsDetailed: [{ skill: sport.value, level: PROFESSIONAL }],
    });

    await as("patch", `/skills/${sport.id}`)
      .send({ sectionId: pro.id })
      .expect(200);
    expect((await picksOf(talent.talentId)).skillsDetailed).toEqual([
      { skill: sport.value, level: PROFESSIONAL },
    ]);

    const res = await as("patch", `/skills/${sport.id}`)
      .send({ sectionId: plain.id })
      .expect(200);
    expect((await picksOf(talent.talentId)).skillsDetailed).toEqual([
      { skill: sport.value },
    ]);
    const moved = res.body.groups
      .flatMap((g: { sections: unknown[] }) => g.sections)
      .find((s: { id: string }) => s.id === plain.id);
    expect(moved.skills.at(-1).id).toBe(sport.id);
    await as("patch", `/skills/${sport.id}`)
      .send({ sectionId: "nope" })
      .expect(404);
  });

  // Round 4 set 3: the two new scales follow the same rule.
  it("puts sections on BACKGROUND / LICENCE and strips levels that leave them", async () => {
    const LICENSED = SKILL_LEVELS.LICENCE.ar[1]!;
    const QUALIFIED = SKILL_LEVELS.BACKGROUND.ar[2]!;
    const created = await request(ctx.app.getHttpServer())
      .post(`${BASE}/groups/${plain.groupId}/sections`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        title: { ar: "خلفية مهنية", en: "Background" },
        levels: "BACKGROUND",
      })
      .expect(201);
    const background = created.body.groups
      .flatMap(
        (g: { sections: { id: string; levels: string }[] }) => g.sections,
      )
      .find((s: { levels: string }) => s.levels === "BACKGROUND");
    expect(background).toBeDefined();

    await as("patch", `/sections/${lang.id}`)
      .send({ levels: "LICENCE" })
      .expect(200);
    const talent = await actors.talent({
      skillsDetailed: [{ skill: language.value, level: LICENSED }],
    });
    await as("patch", `/skills/${language.id}`)
      .send({ sectionId: background.id })
      .expect(200);
    expect((await picksOf(talent.talentId)).skillsDetailed).toEqual([
      { skill: language.value },
    ]);

    const other = await actors.talent({
      skillsDetailed: [{ skill: language.value, level: QUALIFIED }],
    });
    await as("patch", `/sections/${background.id}`)
      .send({ levels: "BACKGROUND" })
      .expect(200);
    expect((await picksOf(other.talentId)).skillsDetailed).toEqual([
      { skill: language.value, level: QUALIFIED },
    ]);
    await as("patch", `/sections/${background.id}`)
      .send({ levels: "LANG" })
      .expect(200);
    expect((await picksOf(other.talentId)).skillsDetailed).toEqual([
      { skill: language.value },
    ]);
    await as("patch", `/sections/${background.id}`)
      .send({ levels: "NOPE" })
      .expect(400);
  });

  it("counts usage per skill id in grouped queries, omitting unused skills", async () => {
    await actors.talent({
      skillsDetailed: [
        { skill: language.value, level: FLUENT },
        { skill: sport.value },
      ],
    });
    await actors.talent({ skills: [language.value] });
    await actors.role({ requiredSkills: [sport.value], preferredSkills: [] });
    await actors.role({
      requiredSkills: [language.value],
      preferredSkills: [language.value],
    });

    const res = await as("get", "/usage").expect(200);

    expect(res.body.bySkillId).toEqual({
      [language.id]: { talents: 2, roles: 1, leveledPicks: 1 },
      [sport.id]: { talents: 1, roles: 1, leveledPicks: 0 },
    });
  });
});
