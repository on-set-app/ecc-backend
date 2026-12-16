// =============================================================================
// Round 3 — talent skill picks are validated against the LIVE taxonomy:
// unknown skills, off-scale levels and new picks of archived skills are 400,
// while archived and legacy picks a talent already holds are kept. Admin
// edits take effect on the next request.
// =============================================================================
import request from "supertest";

import { SKILL_LEVELS, SkillTaxonomyView } from "@shared";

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

const ADMIN_BASE = "/v1/admin/skill-taxonomy";
const PROFILE = "/v1/talents/me";
const PRO_TOP = SKILL_LEVELS.PRO.ar[2]!;
const LANG_TOP = SKILL_LEVELS.LANG.ar[2]!;

describe("integration — talent skill picks against the live taxonomy", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let actors: TaxonomyActors;
  let adminToken: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    actors = taxonomyActors(prisma, tokens, "+2010968");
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
    adminToken = (await actors.admin()).token;
  });

  const http = () => request(ctx.app.getHttpServer());
  const patchPicks = (token: string, skillsDetailed: unknown) =>
    http()
      .patch(PROFILE)
      .set("Authorization", `Bearer ${token}`)
      .send({ skillsDetailed });
  const admin = (method: "post" | "patch", path: string) =>
    http()
      [method](`${ADMIN_BASE}${path}`)
      .set("Authorization", `Bearer ${adminToken}`);

  const pro = seedSection("PRO");
  const plain = seedSection(null);
  const guitarLike = pro.skills.find((k) => !k.archived)!;
  const active = plain.skills.filter((k) => !k.archived);

  it("accepts known skills with levels on their scale", async () => {
    const talent = await actors.talent();
    await patchPicks(talent.token, [
      { skill: guitarLike.value, level: PRO_TOP },
      { skill: active[0]!.value },
    ]).expect(200);

    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.talentId },
    });
    expect(row.skills).toEqual([guitarLike.value, active[0]!.value]);
  });

  it("refuses an unknown skill and an off-scale level with the field path", async () => {
    const talent = await actors.talent();

    const unknown = await patchPicks(talent.token, [
      { skill: active[0]!.value },
      { skill: "مهارة غير موجودة" },
    ]).expect(400);
    expect(unknown.body).toMatchObject({
      code: "VALIDATION_FAILED",
      params: { field: "skillsDetailed.1.skill" },
    });

    const offScale = await patchPicks(talent.token, [
      { skill: guitarLike.value, level: LANG_TOP },
    ]).expect(400);
    expect(offScale.body.params.field).toBe("skillsDetailed.0.level");
  });

  it("refuses a NEW pick of a skill the admin just archived, but keeps it for talents who hold it", async () => {
    const skill = active[1]!;
    const holder = await actors.talent({
      skillsDetailed: [{ skill: skill.value }],
    });
    const newcomer = await actors.talent();

    await admin("patch", `/skills/${skill.id}`)
      .send({ archived: true })
      .expect(200);

    const refused = await patchPicks(newcomer.token, [
      { skill: skill.value },
    ]).expect(400);
    expect(refused.body.params.field).toBe("skillsDetailed.0.skill");
    await patchPicks(holder.token, [
      { skill: skill.value },
      { skill: active[0]!.value },
    ]).expect(200);
  });

  it("keeps legacy free-text values the talent already holds", async () => {
    const talent = await actors.talent({ skills: ["رقص"] });
    await patchPicks(talent.token, [{ skill: "رقص" }]).expect(200);
    const stranger = await actors.talent();
    await patchPicks(stranger.token, [{ skill: "رقص" }]).expect(400);
  });

  it("offers an admin-created skill immediately, with its section's scale", async () => {
    const res = await admin("post", `/sections/${pro.id}/skills`)
      .send({ label: { ar: "رماية بالقوس", en: "Archery" } })
      .expect(201);
    expect(
      SkillTaxonomyView.parse(res.body)
        .groups.flatMap((g) => g.sections.flatMap((s) => s.skills))
        .some((k) => k.value === "رماية بالقوس"),
    ).toBe(true);

    const talent = await actors.talent();
    await patchPicks(talent.token, [
      { skill: "رماية بالقوس", level: PRO_TOP },
    ]).expect(200);
  });

  // Round 4 set 3: SkillPick.level is nullable on input. null clears a
  // stored level; an omitted level survives only on BACKGROUND / LICENCE
  // sections, so a set-2 build that can't show those levels doesn't wipe
  // them; on LANG / PRO it still means "no level".
  it("keeps an omitted LICENCE level, clears it on null, and drops omitted PRO levels", async () => {
    const LICENSED = SKILL_LEVELS.LICENCE.ar[1]!;
    const drive = seedSection(null, 1);
    await admin("patch", `/sections/${drive.id}`)
      .send({ levels: "LICENCE" })
      .expect(200);
    const car = drive.skills.find((k) => !k.archived)!;
    const talent = await actors.talent();
    const stored = async () =>
      (
        await prisma.talentProfile.findUniqueOrThrow({
          where: { id: talent.talentId },
        })
      ).skillsDetailed;

    await patchPicks(talent.token, [
      { skill: car.value, level: LICENSED },
      { skill: guitarLike.value, level: PRO_TOP },
    ]).expect(200);
    const saved = await patchPicks(talent.token, [
      { skill: car.value },
      { skill: guitarLike.value },
    ]).expect(200);
    expect(await stored()).toEqual([
      { skill: car.value, level: LICENSED },
      { skill: guitarLike.value },
    ]);
    expect(saved.body.skillsDetailed).toEqual([
      { skill: car.value, level: LICENSED },
      { skill: guitarLike.value },
    ]);

    await patchPicks(talent.token, [{ skill: car.value, level: null }]).expect(
      200,
    );
    expect(await stored()).toEqual([{ skill: car.value }]);

    const offScale = await patchPicks(talent.token, [
      { skill: car.value, level: PRO_TOP },
    ]).expect(400);
    expect(offScale.body.params.field).toBe("skillsDetailed.0.level");
  });

  it("refuses an archived pick when the profile is created", async () => {
    // The seed archives nothing since round 4 set 3; archive one first.
    const retired = active[1]!;
    await admin("patch", `/skills/${retired.id}`)
      .send({ archived: true })
      .expect(200);
    const user = await prisma.user.create({
      data: {
        phone: "+201096899999",
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role: "TALENT" });
    const body = {
      displayName: "Mona Adel",
      dob: "1996-02-02T00:00:00.000Z",
      gender: "FEMALE",
      governorate: "Cairo",
      categories: ["ACTOR"],
      skillsDetailed: [{ skill: retired.value }],
    };

    const res = await http()
      .post(PROFILE)
      .set("Authorization", `Bearer ${pair.accessToken}`)
      .send(body)
      .expect(400);
    expect(res.body.params.field).toBe("skillsDetailed.0.skill");
    expect(
      await prisma.talentProfile.count({ where: { userId: user.id } }),
    ).toBe(0);

    await http()
      .post(PROFILE)
      .set("Authorization", `Bearer ${pair.accessToken}`)
      .send({ ...body, skillsDetailed: [{ skill: active[0]!.value }] })
      .expect(201);
  });
});
