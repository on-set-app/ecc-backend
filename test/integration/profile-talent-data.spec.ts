// =============================================================================
// Talent profile phase (B1) — the new talent data end to end:
//   - POST / PATCH /v1/talents/me write each new key, GET /v1/talents/me reads
//     it back, null erases (lists read [], availability OPEN), [] clears,
//     and the cross-field rules answer 400 VALIDATION_FAILED (on PATCH too);
//   - BUSY carries a day, OPEN / NOT_LOOKING / null clear it;
//   - recent brands older than 12 months are dropped on write and hidden on
//     read (the owner too), so a list read before the window moved can be
//     sent back after it;
//   - GET /v1/public/talents/:id (and by-slug) filters per audience: recent
//     brands for non-owners, chest / waist / hips like weightKg, and the
//     effective availability (an expired BUSY reads OPEN).
// UX phase B3a: BUSY and NOT_LOOKING are an old app's values now, stored as
// sent. availabilityStatus reads on the new list: BUSY with a day reads
// NOT_AVAILABLE from the next day (busyUntil still that day), NOT_LOOKING
// reads NOT_AVAILABLE (ux-b3a-value-lists.spec.ts covers the new values).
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
      { training: null },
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
      { recentBrands: null },
      { recentBrands: [] },
    ],
    [
      "notOpenTo",
      { notOpenTo: ["مايوه", "محتوى سياسي", "مايوه"] },
      { notOpenTo: ["مايوه", "محتوى سياسي"] },
      { notOpenTo: null },
      { notOpenTo: [] },
    ],
    [
      "chestCm",
      { chestCm: 90 },
      { chestCm: 90 },
      { chestCm: null },
      { chestCm: null },
    ],
    [
      "waistCm",
      { waistCm: 70 },
      { waistCm: 70 },
      { waistCm: null },
      { waistCm: null },
    ],
    [
      "hipsCm",
      { hipsCm: 96 },
      { hipsCm: 96 },
      { hipsCm: null },
      { hipsCm: null },
    ],
    [
      "availability",
      { availabilityStatus: "BUSY", busyUntil: daysAhead(10) },
      {
        availabilityStatus: "NOT_AVAILABLE",
        availableFrom: daysAhead(11),
        busyUntil: daysAhead(10),
      },
      { availabilityStatus: null },
      { availabilityStatus: "OPEN", availableFrom: null, busyUntil: null },
    ],
  ])(
    "PATCH round-trips %s and erases it with null",
    async (_, body, stored, erase, erased) => {
      const t = await makeTalent();
      const written = await patch(t.token, body).expect(200);
      expect(written.body).toMatchObject(stored);
      expect((await getMe(t.token)).body).toMatchObject(stored);

      const res = await patch(t.token, erase).expect(200);
      expect(res.body).toMatchObject(erased);
      expect((await getMe(t.token)).body).toMatchObject(erased);
    },
  );

  it("clears a list with [] as well as null", async () => {
    const t = await makeTalent();
    await patch(t.token, {
      training: [{ title: "Workshop" }],
      recentBrands: [{ category: "TECH", month: monthsAgo(0) }],
      notOpenTo: ["مايوه"],
    }).expect(200);
    const res = await patch(t.token, {
      training: [],
      recentBrands: [],
      notOpenTo: [],
    }).expect(200);
    expect(res.body).toMatchObject({
      training: [],
      recentBrands: [],
      notOpenTo: [],
    });
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: t.talentId },
    });
    expect(row).toMatchObject({
      training: [],
      recentBrands: [],
      notOpenTo: [],
    });
  });

  it("stores OPEN and clears busyUntil when availabilityStatus is erased with null", async () => {
    const t = await makeTalent();
    await patch(t.token, {
      availabilityStatus: "BUSY",
      busyUntil: daysAhead(10),
    }).expect(200);
    await patch(t.token, { availabilityStatus: null, busyUntil: null }).expect(
      200,
    );
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: t.talentId },
    });
    expect(row).toMatchObject({ availabilityStatus: "OPEN", busyUntil: null });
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
      availabilityStatus: "NOT_AVAILABLE",
      availableFrom: daysAhead(4),
      busyUntil: daysAhead(3),
    });
  });

  it.each([
    ["OPEN", "OPEN"],
    ["NOT_LOOKING", "NOT_AVAILABLE"],
  ])(
    "clears busyUntil when the status becomes %s",
    async (availabilityStatus, read) => {
      const t = await makeTalent();
      await patch(t.token, {
        availabilityStatus: "BUSY",
        busyUntil: daysAhead(30),
      }).expect(200);
      const res = await patch(t.token, { availabilityStatus }).expect(200);
      expect(res.body).toMatchObject({
        availabilityStatus: read,
        availableFrom: null,
        busyUntil: null,
      });
      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: t.talentId },
      });
      expect(row).toMatchObject({
        availabilityStatus,
        availableFrom: null,
        busyUntil: null,
      });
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
      "a day with a null status",
      { availabilityStatus: null, busyUntil: daysAhead(5) },
      "busyUntil",
    ],
    [
      "11 recent brands",
      {
        recentBrands: Array.from({ length: 11 }, () => ({
          category: "OTHER",
          month: monthsAgo(0),
        })),
      },
      "recentBrands",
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

  it("drops a brand older than the window instead of refusing it", async () => {
    const t = await makeTalent();
    const res = await patch(t.token, {
      recentBrands: [
        { category: "CARS", month: monthsAgo(13), brand: "Old Motors" },
        { category: "TECH", month: monthsAgo(1), brand: "Nile" },
      ],
    }).expect(200);
    expect(res.body.recentBrands).toEqual([
      {
        category: "TECH",
        month: monthsAgo(1),
        brand: "Nile",
        showBrand: false,
      },
    ]);
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: t.talentId },
    });
    expect(row.recentBrands).toEqual([
      {
        category: "TECH",
        month: monthsAgo(1),
        brand: "Nile",
        showBrand: false,
      },
    ]);
  });

  describe("after the recent-brands window moves", () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    /** Move only Date: timers, ticks and I/O keep running for real. */
    function moveClock(to: Date): void {
      jest.useFakeTimers({
        now: to,
        doNotFake: [
          "hrtime",
          "nextTick",
          "performance",
          "queueMicrotask",
          "requestAnimationFrame",
          "cancelAnimationFrame",
          "requestIdleCallback",
          "cancelIdleCallback",
          "setImmediate",
          "clearImmediate",
          "setInterval",
          "clearInterval",
          "setTimeout",
          "clearTimeout",
        ],
      });
    }

    it("accepts the list the app read before it, dropping the aged-out entry", async () => {
      const t = await makeTalent();
      const saved = {
        category: "BANKING",
        month: monthsAgo(0),
        brand: "Cairo Bank",
        showBrand: true,
      };
      await patch(t.token, { recentBrands: [saved] }).expect(200);
      // The app reads the list and keeps it.
      const held = (await getMe(t.token)).body.recentBrands as object[];
      expect(held).toEqual([saved]);

      // About 13 months later the saved month has left the window.
      moveClock(new Date(Date.now() + 400 * 24 * 60 * 60 * 1000));
      const token = (
        await tokens.issuePair({ userId: t.userId, role: "TALENT" })
      ).accessToken;

      // The owner no longer sees it either.
      expect((await getMe(token)).body.recentBrands).toEqual([]);

      // The app adds a brand to the list it still holds and sends it back.
      const added = { category: "TECH", month: monthsAgo(0), brand: "Nile" };
      const res = await patch(token, {
        recentBrands: [...held, added],
      }).expect(200);
      const fresh = { ...added, showBrand: false };
      expect(res.body.recentBrands).toEqual([fresh]);
      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: t.talentId },
      });
      expect(row.recentBrands).toEqual([fresh]);
    });

    it("never stores more than the 10 the app may send", async () => {
      const t = await makeTalent();
      const ten = Array.from({ length: 10 }, (_, i) => ({
        category: "OTHER",
        month: monthsAgo(i === 0 ? 12 : 0),
      }));
      await patch(t.token, { recentBrands: ten }).expect(200);

      // A month later the oldest entry has aged out; the app still holds 10.
      moveClock(new Date(Date.now() + 35 * 24 * 60 * 60 * 1000));
      const token = (
        await tokens.issuePair({ userId: t.userId, role: "TALENT" })
      ).accessToken;
      const res = await patch(token, { recentBrands: ten }).expect(200);
      expect(res.body.recentBrands).toHaveLength(9);
      // An 11th entry is refused whatever has aged out.
      await patch(token, {
        recentBrands: [...ten, { category: "TECH", month: monthsAgo(0) }],
      }).expect(400);
      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: t.talentId },
      });
      expect(row.recentBrands).toHaveLength(9);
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
      availabilityStatus: "NOT_AVAILABLE",
      availableFrom: null,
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
        // UX phase B3a: an old app's value; it reads NOT_AVAILABLE from the
        // next day.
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

  it("gives the owner everything in the window", async () => {
    const t = await fullTalent();
    const me = await getMe(t.token);
    expect(me.body).toMatchObject({
      ...SHARED,
      chestCm: 88,
      waistCm: 66,
      hipsCm: 92,
      availabilityStatus: "NOT_AVAILABLE",
      availableFrom: daysAhead(8),
      busyUntil: daysAhead(7),
    });
    // The last 12 months, with showBrand. The 13-month-old entry is hidden
    // from the owner too.
    expect(me.body.recentBrands).toEqual([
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
    ]);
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
        availabilityStatus: "NOT_AVAILABLE",
        availableFrom: daysAhead(8),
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
