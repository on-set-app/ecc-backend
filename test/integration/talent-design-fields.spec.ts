// =============================================================================
// Design profile fields (docs/ux-phase/B9-design-profile-fields.md), end to
// end:
//   - POST / PATCH /v1/talents/me take the new fields (absent leaves, null
//     erases, a list replaces and is deduplicated, a bad value is 400
//     VALIDATION_FAILED at the key's path);
//   - an older build's whole-profile save (without the keys) keeps them;
//   - reads: nationality for the owner, producers (verified or not) and
//     admins, null for the public and other talents; every other field for
//     every audience;
//   - external credits take a live project type key (unknown: 400
//     PROJECT_TYPE_INVALID, nothing stored) and a billing.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";
import { PROJECT_TYPE_TAXONOMY_SEED } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface TalentActor {
  readonly talentId: string;
  readonly slug: string;
  readonly token: string;
}

const DESIGN = {
  nationality: "eg",
  facialHair: "SHORT_BEARD",
  remoteWork: true,
  workSchedule: "FLEXIBLE",
  actingExperience: "INTERMEDIATE",
  commercialExperience: "BEGINNER",
  modelingExperience: "ADVANCED",
  specializations: ["FILM_TV", "COMMERCIAL_ACTING", "FILM_TV"],
  actingGenres: ["DRAMA", "COMEDY", "THRILLER"],
  rolePreferences: ["LEAD", "SUPPORTING", "SPEAKING"],
  modelingPreferences: ["ECOMMERCE", "EDITORIAL"],
  onCameraSpeaking: true,
  preferredIndustries: ["FOOD_DRINKS", "RETAIL", "HOSPITALITY"],
  contentTypes: ["UGC", "PRODUCT_PRESENTATION"],
};

const STORED = {
  ...DESIGN,
  nationality: "EG",
  specializations: ["FILM_TV", "COMMERCIAL_ACTING"],
};

const { nationality: _nationality, ...SHARED } = STORED;

const NOT_SAID = {
  nationality: null,
  facialHair: null,
  remoteWork: null,
  workSchedule: null,
  actingExperience: null,
  commercialExperience: null,
  modelingExperience: null,
  specializations: [],
  actingGenres: [],
  rolePreferences: [],
  modelingPreferences: [],
  onCameraSpeaking: null,
  preferredIndustries: [],
  contentTypes: [],
};

const LIVE_TYPE_KEY = PROJECT_TYPE_TAXONOMY_SEED.groups
  .filter((group) => !group.archived)
  .flatMap((group) => group.types)
  .find((type) => !type.archived)!.key;

describe("integration — design profile fields", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let server: Server;
  let phoneSeq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    server = ctx.app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    for (let attempt = 1; ; attempt += 1) {
      try {
        await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
        return;
      } catch (err) {
        const deadlock = String(err).includes("40P01");
        if (!deadlock || attempt >= 5) throw err;
        await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    }
  });

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  function nextPhone(): string {
    phoneSeq += 1;
    return `+2016${String(phoneSeq).padStart(8, "0")}`;
  }

  async function makeUser(role: "TALENT" | "PRODUCER" | "ADMIN") {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role }))
      .accessToken;
    return { userId: user.id, token };
  }

  async function makeTalent(): Promise<TalentActor> {
    const { userId, token } = await makeUser("TALENT");
    const slug = `design-talent-${phoneSeq}`;
    const talent = await prisma.talentProfile.create({
      data: {
        userId,
        displayName: `Talent ${phoneSeq}`,
        slug,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "MALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR", "COMMERCIAL_TALENT"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
      },
    });
    return { talentId: talent.id, slug, token };
  }

  async function makeProducer(verified: boolean): Promise<string> {
    const { userId, token } = await makeUser("PRODUCER");
    await prisma.producerProfile.create({
      data: {
        userId,
        companyName: "Mizan",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified,
        canSearchTalent: true,
      },
    });
    return token;
  }

  const patchMe = (token: string, body: object) =>
    request(server).patch("/v1/talents/me").set(auth(token)).send(body);
  const getMe = (token: string) =>
    request(server).get("/v1/talents/me").set(auth(token)).expect(200);

  describe("writes", () => {
    it("PATCH stores them, absent leaves them and null erases them", async () => {
      const t = await makeTalent();
      expect((await getMe(t.token)).body).toMatchObject(NOT_SAID);

      await patchMe(t.token, DESIGN).expect(200);
      expect((await getMe(t.token)).body).toMatchObject(STORED);

      // Absent leaves every stored value.
      await patchMe(t.token, { bio: "Hello" }).expect(200);
      expect((await getMe(t.token)).body).toMatchObject(STORED);

      // A list replaces the stored one.
      await patchMe(t.token, { actingGenres: ["HORROR"] }).expect(200);
      expect((await getMe(t.token)).body.actingGenres).toEqual(["HORROR"]);

      // null erases (a list stores []).
      await patchMe(t.token, {
        nationality: null,
        facialHair: null,
        remoteWork: null,
        workSchedule: null,
        actingExperience: null,
        commercialExperience: null,
        modelingExperience: null,
        specializations: null,
        actingGenres: null,
        rolePreferences: null,
        modelingPreferences: null,
        onCameraSpeaking: null,
        preferredIndustries: null,
        contentTypes: null,
      }).expect(200);
      expect((await getMe(t.token)).body).toMatchObject(NOT_SAID);
      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: t.talentId },
      });
      expect(row.actingGenres).toEqual([]);
      expect(row.nationality).toBeNull();
    });

    it("POST /v1/talents/me stores them on create", async () => {
      const { token } = await makeUser("TALENT");
      await request(server)
        .post("/v1/talents/me")
        .set(auth(token))
        .send({
          displayName: "Omar Adel",
          dob: "1994-03-18T00:00:00.000Z",
          gender: "MALE",
          governorate: "Cairo",
          categories: ["ACTOR"],
          ...DESIGN,
        })
        .expect(201);
      expect((await getMe(token)).body).toMatchObject(STORED);
    });

    it.each([
      ["nationality", "XX"],
      ["facialHair", "BEARD"],
      ["workSchedule", "NIGHTS"],
      ["modelingExperience", "EXPERT"],
      ["rolePreferences", ["EXTRA"]],
      ["preferredIndustries", ["AUTOMOTIVE"]],
      ["onCameraSpeaking", "yes"],
    ])(
      "refuses %s = %j with 400 at its path, storing nothing",
      async (key, value) => {
        const t = await makeTalent();
        const res = await patchMe(t.token, { [key]: value, bio: "x" }).expect(
          400,
        );
        expect(res.body.code).toBe("VALIDATION_FAILED");
        expect(JSON.stringify(res.body)).toContain(key);
        expect((await getMe(t.token)).body.bio).not.toBe("x");
      },
    );

    it("keeps them through an older build's whole-profile save", async () => {
      const t = await makeTalent();
      await patchMe(t.token, DESIGN).expect(200);
      const me = (await getMe(t.token)).body;
      // An older build sends back the fields it knows, none of these.
      await patchMe(t.token, {
        displayName: me.displayName,
        bio: "Saved by 21.1",
        heightCm: 180,
        skills: me.skills,
        languages: me.languages,
        dialects: me.dialects,
        openToTravel: me.openToTravel,
      }).expect(200);
      expect((await getMe(t.token)).body).toMatchObject({
        ...STORED,
        bio: "Saved by 21.1",
      });
    });
  });

  describe("reads", () => {
    it.each([
      ["a verified producer", "verified", true],
      ["an unverified producer", "unverified", true],
      ["an admin", "admin", true],
      ["the public", "anonymous", false],
      ["another talent", "talent", false],
    ])(
      "gives %s every field, and the nationality only to casting viewers",
      async (_, who, seesNationality) => {
        const t = await makeTalent();
        await patchMe(t.token, DESIGN).expect(200);
        let token: string | null = null;
        if (who === "verified") token = await makeProducer(true);
        if (who === "unverified") token = await makeProducer(false);
        if (who === "admin") token = (await makeUser("ADMIN")).token;
        if (who === "talent") token = (await makeTalent()).token;

        for (const path of [
          `/v1/public/talents/${t.talentId}`,
          `/v1/public/talents/by-slug/${t.slug}`,
        ]) {
          const req = request(server).get(path);
          if (token) req.set(auth(token));
          const res = await req.expect(200);
          expect(res.body).toMatchObject(SHARED);
          expect(res.body.nationality).toBe(seesNationality ? "EG" : null);
        }
      },
    );
  });

  describe("external credits", () => {
    it("stores a live project type key and a billing", async () => {
      const t = await makeTalent();
      const res = await request(server)
        .post("/v1/talents/me/external-credits")
        .set(auth(t.token))
        .send({
          title: "The Silent Room",
          year: 2026,
          projectTypeKey: LIVE_TYPE_KEY,
          billing: "SUPPORTING",
        })
        .expect(201);
      expect(res.body).toMatchObject({
        title: "The Silent Room",
        projectTypeKey: LIVE_TYPE_KEY,
        billing: "SUPPORTING",
      });
      const view = await request(server)
        .get(`/v1/public/talents/${t.talentId}`)
        .expect(200);
      expect(view.body.externalCredits[0]).toMatchObject({
        projectTypeKey: LIVE_TYPE_KEY,
        billing: "SUPPORTING",
      });
    });

    it("refuses an unknown project type with 400 PROJECT_TYPE_INVALID and stores nothing", async () => {
      const t = await makeTalent();
      const res = await request(server)
        .post("/v1/talents/me/external-credits")
        .set(auth(t.token))
        .send({ title: "Old show", projectTypeKey: "no_such_type" })
        .expect(400);
      expect(res.body.code).toBe("PROJECT_TYPE_INVALID");
      expect(
        await prisma.externalCredit.count({ where: { talentId: t.talentId } }),
      ).toBe(0);
    });

    it("still takes a credit without them, as older builds send it", async () => {
      const t = await makeTalent();
      const res = await request(server)
        .post("/v1/talents/me/external-credits")
        .set(auth(t.token))
        .send({ title: "Ad", year: 2025 })
        .expect(201);
      expect(res.body).toMatchObject({ projectTypeKey: null, billing: null });
    });
  });
});
