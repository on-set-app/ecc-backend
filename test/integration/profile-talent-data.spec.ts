// =============================================================================
// Talent profile phase (B1) — the new talent data end to end:
//   - POST / PATCH /v1/talents/me write each new key, GET /v1/talents/me reads
//     it back, null erases, [] clears, and the cross-field rules answer 400
//     VALIDATION_FAILED (on PATCH too);
//   - BUSY carries a day, OPEN / NOT_LOOKING clear it;
//   - GET /v1/public/talents/:id (and by-slug) filters per audience: recent
//     brands for non-owners, chest / waist / hips like weightKg, and the
//     effective availability (an expired BUSY reads OPEN).
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { toPlatformDay } from "../../src/shared";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface TalentActor {
  readonly userId: string;
  readonly talentId: string;
  readonly slug: string;
  readonly token: string;
}

/** `YYYY-MM` that many months before the current Cairo month. */
function monthsAgo(n: number): string {
  const [y, m] = toPlatformDay(new Date()).split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 - n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** `YYYY-MM-DD` that many days after the current Cairo day. */
function daysAhead(n: number): string {
  const [y, m, d] = toPlatformDay(new Date()).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

describe("integration — talent profile data (B1)", () => {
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

  function nextPhone(): string {
    phoneSeq += 1;
    return `+2015${String(phoneSeq).padStart(8, "0")}`;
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
    const slug = `b1-talent-${phoneSeq}`;
    const talent = await prisma.talentProfile.create({
      data: {
        userId,
        displayName: `Talent ${phoneSeq}`,
        slug,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR", "COMMERCIAL_TALENT"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
      },
    });
    return { userId, talentId: talent.id, slug, token };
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

  const patch = (token: string, body: object) =>
    request(server)
      .patch("/v1/talents/me")
      .set("Authorization", `Bearer ${token}`)
      .send(body);
  const getMe = (token: string) =>
    request(server)
      .get("/v1/talents/me")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

  // ===========================================================================
  // Writes
  // ===========================================================================

  it("reads the defaults for a talent who never set anything", async () => {
    const t = await makeTalent();
    const me = await getMe(t.token);
    expect(me.body).toMatchObject({
      playingAgeMin: null,
      playingAgeMax: null,
      training: [],
      recentBrands: [],
      notOpenTo: [],
      chestCm: null,
      waistCm: null,
      hipsCm: null,
      availabilityStatus: "OPEN",
      busyUntil: null,
    });
  });

  it.each([
    [
      "playing age",
      { playingAgeMin: 22, playingAgeMax: 30 },
      { playingAgeMin: 22, playingAgeMax: 30 },
      { playingAgeMin: null, playingAgeMax: null },
    ],
    [
      "training",
      {
        training: [
          { title: "Acting workshop", place: "Studio Misr", year: 2024 },
          { title: "Voice class" },
        ],
      },
      {
        training: [
          { title: "Acting workshop", place: "Studio Misr", year: 2024 },
          { title: "Voice class", place: null, year: null },
        ],
      },
      { training: [] },
    ],
    [
      "recentBrands",
      {
        recentBrands: [
          {
            category: "TELECOM",
            month: monthsAgo(0),
            brand: "Nile Mobile",
            showBrand: true,
          },
          { category: "BANKING", month: monthsAgo(12) },
        ],
      },
      {
        recentBrands: [
          {
            category: "TELECOM",
            month: monthsAgo(0),
            brand: "Nile Mobile",
            showBrand: true,
          },
          {
            category: "BANKING",
            month: monthsAgo(12),
            brand: null,
            showBrand: false,
          },
        ],
      },
      { recentBrands: [] },
    ],
    [
      "notOpenTo",
      { notOpenTo: ["مايوه", "محتوى سياسي", "مايوه"] },
      { notOpenTo: ["مايوه", "محتوى سياسي"] },
      { notOpenTo: [] },
    ],
    ["chestCm", { chestCm: 90 }, { chestCm: 90 }, { chestCm: null }],
    ["waistCm", { waistCm: 70 }, { waistCm: 70 }, { waistCm: null }],
    ["hipsCm", { hipsCm: 96 }, { hipsCm: 96 }, { hipsCm: null }],
    [
      "availability",
      { availabilityStatus: "BUSY", busyUntil: daysAhead(10) },
      { availabilityStatus: "BUSY", busyUntil: daysAhead(10) },
      { availabilityStatus: "OPEN", busyUntil: null },
    ],
  ])("PATCH round-trips %s and erases it", async (_, body, stored, erase) => {
    const t = await makeTalent();
    const written = await patch(t.token, body).expect(200);
    expect(written.body).toMatchObject(stored);
    expect((await getMe(t.token)).body).toMatchObject(stored);

    const erased = await patch(t.token, erase).expect(200);
    expect(erased.body).toMatchObject(erase);
    expect((await getMe(t.token)).body).toMatchObject(erase);
  });

  it("leaves the other B1 keys alone on a PATCH that does not carry them", async () => {
    const t = await makeTalent();
    await patch(t.token, {
      playingAgeMin: 20,
      playingAgeMax: 25,
      chestCm: 88,
      notOpenTo: ["مايوه"],
      availabilityStatus: "BUSY",
      busyUntil: daysAhead(3),
    }).expect(200);
    await patch(t.token, { bio: "Stage and screen." }).expect(200);
    expect((await getMe(t.token)).body).toMatchObject({
      playingAgeMin: 20,
      playingAgeMax: 25,
      chestCm: 88,
      notOpenTo: ["مايوه"],
      availabilityStatus: "BUSY",
      busyUntil: daysAhead(3),
    });
  });

  it.each(["OPEN", "NOT_LOOKING"])(
    "clears busyUntil when the status becomes %s",
    async (availabilityStatus) => {
      const t = await makeTalent();
      await patch(t.token, {
        availabilityStatus: "BUSY",
        busyUntil: daysAhead(30),
      }).expect(200);
      const res = await patch(t.token, { availabilityStatus }).expect(200);
      expect(res.body).toMatchObject({ availabilityStatus, busyUntil: null });
      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: t.talentId },
      });
      expect(row.busyUntil).toBeNull();
    },
  );

  it.each([
    ["one playing age alone", { playingAgeMin: 20 }, "playingAgeMax"],
    [
      "a playing age with a null",
      { playingAgeMin: 20, playingAgeMax: null },
      "playingAgeMax",
    ],
    ["min > max", { playingAgeMin: 31, playingAgeMax: 30 }, "playingAgeMin"],
    ["busyUntil alone", { busyUntil: daysAhead(5) }, "busyUntil"],
    ["BUSY without a day", { availabilityStatus: "BUSY" }, "busyUntil"],
    [
      "a day with OPEN",
      { availabilityStatus: "OPEN", busyUntil: daysAhead(5) },
      "busyUntil",
    ],
    [
      "a past day",
      { availabilityStatus: "BUSY", busyUntil: daysAhead(-2) },
      "busyUntil",
    ],
    [
      "a day past a year",
      { availabilityStatus: "BUSY", busyUntil: daysAhead(367) },
      "busyUntil",
    ],
    [
      "a brand month 13 months back",
      { recentBrands: [{ category: "CARS", month: monthsAgo(13) }] },
      "recentBrands.0.month",
    ],
    [
      "a future brand month",
      { recentBrands: [{ category: "CARS", month: monthsAgo(-2) }] },
      "recentBrands.0.month",
    ],
    ["an unknown chip", { notOpenTo: ["Swimwear"] }, "notOpenTo.0"],
    ["chest below 40", { chestCm: 39 }, "chestCm"],
    [
      "11 training entries",
      { training: Array.from({ length: 11 }, (_, i) => ({ title: `T${i}` })) },
      "training",
    ],
  ])("PATCH refuses %s with 400", async (_, body, field) => {
    const t = await makeTalent();
    const res = await patch(t.token, body).expect(400);
    expect(res.body.code).toBe("VALIDATION_FAILED");
    const paths = (
      res.body.params.issues as { path: (string | number)[] }[]
    ).map((i) => i.path.join("."));
    expect(paths).toContain(field);
    // Nothing was written.
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: t.talentId },
    });
    expect(row).toMatchObject({
      playingAgeMin: null,
      availabilityStatus: "OPEN",
      busyUntil: null,
      chestCm: null,
    });
  });

  it("POST /v1/talents/me stores the new keys on create", async () => {
    const { token } = await makeUser("TALENT");
    const res = await request(server)
      .post("/v1/talents/me")
      .set("Authorization", `Bearer ${token}`)
      .send({
        displayName: "Salma",
        gender: "FEMALE",
        dob: "1998-03-01T00:00:00.000Z",
        governorate: "Cairo",
        categories: ["MODEL"],
        playingAgeMin: 20,
        playingAgeMax: 26,
        chestCm: 86,
        waistCm: 62,
        hipsCm: 90,
        availabilityStatus: "NOT_LOOKING",
      })
      .expect(201);
    expect(res.body).toMatchObject({
      playingAgeMin: 20,
      playingAgeMax: 26,
      chestCm: 86,
      waistCm: 62,
      hipsCm: 90,
      availabilityStatus: "NOT_LOOKING",
      busyUntil: null,
      training: [],
    });

    const bad = await makeUser("TALENT");
    await request(server)
      .post("/v1/talents/me")
      .set("Authorization", `Bearer ${bad.token}`)
      .send({
        displayName: "Salma",
        gender: "FEMALE",
        dob: "1998-03-01T00:00:00.000Z",
        governorate: "Cairo",
        categories: ["ACTOR"],
        playingAgeMax: 26,
      })
      .expect(400);
  });

  // ===========================================================================
  // Views
  // ===========================================================================

  async function fullTalent(): Promise<TalentActor> {
    const t = await makeTalent();
    await prisma.talentProfile.update({
      where: { id: t.talentId },
      data: {
        weightKg: 60,
        playingAgeMin: 22,
        playingAgeMax: 30,
        training: [{ title: "Workshop", place: "Cairo", year: 2024 }],
        recentBrands: [
          {
            category: "TELECOM",
            month: monthsAgo(0),
            brand: "Nile Mobile",
            showBrand: true,
          },
          {
            category: "BANKING",
            month: monthsAgo(12),
            brand: "Cairo Bank",
            showBrand: false,
          },
          {
            category: "CARS",
            month: monthsAgo(13),
            brand: "Old Motors",
            showBrand: true,
          },
        ],
        notOpenTo: ["مايوه"],
        chestCm: 88,
        waistCm: 66,
        hipsCm: 92,
        availabilityStatus: "BUSY",
        busyUntil: new Date(`${daysAhead(7)}T00:00:00.000Z`),
      },
    });
    return t;
  }

  const SHARED = {
    playingAgeMin: 22,
    playingAgeMax: 30,
    training: [{ title: "Workshop", place: "Cairo", year: 2024 }],
    notOpenTo: ["مايوه"],
  };
  const FILTERED_BRANDS = [
    { category: "TELECOM", month: monthsAgo(0), brand: "Nile Mobile" },
    { category: "BANKING", month: monthsAgo(12), brand: null },
  ];

  it("gives the owner everything", async () => {
    const t = await fullTalent();
    const me = await getMe(t.token);
    expect(me.body).toMatchObject({
      ...SHARED,
      chestCm: 88,
      waistCm: 66,
      hipsCm: 92,
      availabilityStatus: "BUSY",
      busyUntil: daysAhead(7),
    });
    expect(me.body.recentBrands).toHaveLength(3);
    expect(me.body.recentBrands[2]).toEqual({
      category: "CARS",
      month: monthsAgo(13),
      brand: "Old Motors",
      showBrand: true,
    });
  });

  it.each([
    ["a verified producer", "verified", true],
    ["an unverified producer", "unverified", false],
    ["an admin", "admin", true],
    ["the public", "anonymous", false],
    ["another talent", "talent", false],
  ])("filters the profile for %s", async (_, who, seesBody) => {
    const t = await fullTalent();
    let auth: string | null = null;
    if (who === "verified") auth = await makeProducer(true);
    if (who === "unverified") auth = await makeProducer(false);
    if (who === "admin") auth = (await makeUser("ADMIN")).token;
    if (who === "talent") auth = (await makeTalent()).token;

    for (const path of [
      `/v1/public/talents/${t.talentId}`,
      `/v1/public/talents/by-slug/${t.slug}`,
    ]) {
      const req = request(server).get(path);
      if (auth) req.set("Authorization", `Bearer ${auth}`);
      const res = await req.expect(200);
      expect(res.body).toMatchObject({
        ...SHARED,
        recentBrands: FILTERED_BRANDS,
        availabilityStatus: "BUSY",
        busyUntil: daysAhead(7),
      });
      for (const entry of res.body.recentBrands as object[]) {
        expect(entry).not.toHaveProperty("showBrand");
      }
      for (const key of ["chestCm", "waistCm", "hipsCm"]) {
        expect(res.body).toHaveProperty(key);
      }
      expect([res.body.chestCm, res.body.waistCm, res.body.hipsCm]).toEqual(
        seesBody ? [88, 66, 92] : [null, null, null],
      );
      expect(res.body.weightKg).toBe(seesBody ? 60 : null);
    }
  });

  it("reads an expired BUSY as OPEN for every audience", async () => {
    const t = await makeTalent();
    await prisma.talentProfile.update({
      where: { id: t.talentId },
      data: {
        availabilityStatus: "BUSY",
        busyUntil: new Date(`${daysAhead(-1)}T00:00:00.000Z`),
      },
    });
    const producer = await makeProducer(true);
    for (const auth of [t.token, producer, null]) {
      const req = request(server).get(
        auth === t.token
          ? "/v1/talents/me"
          : `/v1/public/talents/${t.talentId}`,
      );
      if (auth) req.set("Authorization", `Bearer ${auth}`);
      const res = await req.expect(200);
      expect(res.body).toMatchObject({
        availabilityStatus: "OPEN",
        busyUntil: null,
      });
    }
    // The stored row is untouched; only the read is effective.
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: t.talentId },
    });
    expect(row.availabilityStatus).toBe("BUSY");
  });

  it("degrades bad historical JSON to [] instead of failing the read", async () => {
    const t = await makeTalent();
    await prisma.$executeRawUnsafe(
      `UPDATE "TalentProfile" SET "training" = '{"title": "x"}'::jsonb, "recentBrands" = '"nope"'::jsonb WHERE "id" = $1`,
      t.talentId,
    );
    const me = await getMe(t.token);
    expect(me.body).toMatchObject({ training: [], recentBrands: [] });
    const pub = await request(server)
      .get(`/v1/public/talents/${t.talentId}`)
      .expect(200);
    expect(pub.body).toMatchObject({ training: [], recentBrands: [] });
  });
});
