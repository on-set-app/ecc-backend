// =============================================================================
// Talent search phase — the producer talent search and its live count, end to
// end against a real Postgres:
//   - each new filter alone, a list key matching any of its values (or all,
//     for skills, languages and dialects), and filters combined;
//   - Maybe rows: profiles blank on height, build, hair color or a
//     LIMITED date come after every exact match, each naming what is blank;
//   - the rules stay whatever is asked: deleted, hidden, unlisted, blocking
//     and hidden-age profiles are never found or counted;
//   - GET /v1/talents/count: capped counts, and filters to drop on a zero;
//   - the new sorts, and cursors that walk every order without a skip or a
//     repeat, a pre-phase {id} cursor included;
//   - Arabic spelling variants in the name search;
//   - the roles feed: several types and governorates, and fitsMe.
// Every profile here is made up.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";
import type { Prisma } from "@prisma/client";

import { toPlatformDay } from "../../src/shared/scheduling/platform-day";
import { encodeCursor } from "../../src/common/pagination/cursor";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

type TalentData = Partial<Prisma.TalentProfileUncheckedCreateInput> & {
  /** Last active this many minutes ago (the default order's key). */
  readonly minutesAgo?: number;
  readonly reel?: "VIDEO" | "IMAGE" | "DELETED";
};

interface Producer {
  readonly id: string;
  readonly token: string;
}

type Params = Record<string, string | number | readonly string[]>;

interface SearchItem {
  readonly id: string;
  readonly displayName: string;
  readonly missing?: string[];
}

/** A dob that makes someone `age` today, far from any birthday boundary. */
function dobFor(age: number): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCFullYear(d.getUTCFullYear() - age);
  d.setUTCMonth(d.getUTCMonth() - 6);
  return d;
}

/** A Cairo calendar day `days` from today, and that day as a @db.Date. */
function dayFromToday(days: number): { day: string; date: Date } {
  const day = toPlatformDay(new Date(Date.now() + days * 86_400_000));
  return { day, date: new Date(`${day}T00:00:00.000Z`) };
}

describe("integration — talent search filters, maybe rows and count", () => {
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
    return `+2019${String(phoneSeq).padStart(8, "0")}`;
  }

  async function makeTalent(
    name: string,
    data: TalentData = {},
  ): Promise<string> {
    const { minutesAgo, reel, ...profile } = data;
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        displayName: name,
        dob: dobFor(30),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
        openToTravel: false,
        lastActiveAt: new Date(Date.now() - (minutesAgo ?? 0) * 60_000),
        ...profile,
        userId: user.id,
      },
    });
    if (reel) {
      await prisma.mediaAsset.create({
        data: {
          talentId: talent.id,
          kind: reel === "IMAGE" ? "IMAGE" : "VIDEO",
          url: `https://example.test/media/${talent.id}`,
          isShowreel: true,
          deletedAt: reel === "DELETED" ? new Date() : null,
        },
      });
    }
    return talent.id;
  }

  async function makeProducer(
    opts: { canSearchTalent?: boolean } = {},
  ): Promise<Producer> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Mizan",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
        canSearchTalent: opts.canSearchTalent ?? true,
      },
    });
    const token = (
      await tokens.issuePair({ userId: user.id, role: "PRODUCER" })
    ).accessToken;
    return { id: producer.id, token };
  }

  function query(params: Params): string {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      for (const one of Array.isArray(value) ? value : [value]) {
        qs.append(key, String(one));
      }
    }
    return qs.toString();
  }

  async function search(
    producer: Producer,
    params: Params = {},
    status = 200,
  ): Promise<{ items: SearchItem[]; nextCursor: string | null }> {
    const res = await request(server)
      .get(`/v1/talents?${query({ limit: 50, ...params })}`)
      .set("Authorization", `Bearer ${producer.token}`)
      .expect(status);
    return res.body;
  }

  async function names(producer: Producer, params: Params = {}) {
    return (await search(producer, params)).items.map((i) => i.displayName);
  }

  async function count(producer: Producer, params: Params = {}) {
    const res = await request(server)
      .get(`/v1/talents/count?${query(params)}`)
      .set("Authorization", `Bearer ${producer.token}`)
      .expect(200);
    return res.body as {
      exact: number;
      maybe: number;
      without?: Array<{ filter: string; value?: string; count: number }>;
    };
  }

  /** Every page of a search, `limit` at a time, following nextCursor. */
  async function walk(producer: Producer, params: Params, limit: number) {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 50; page += 1) {
      const body = await search(producer, {
        ...params,
        limit,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...body.items.map((i) => i.displayName));
      cursor = body.nextCursor;
      if (!cursor) return seen;
    }
    throw new Error("search did not end");
  }

  // ---------------------------------------------------------------------------
  // The route
  // ---------------------------------------------------------------------------

  describe("GET /v1/talents/count — the route", () => {
    it("answers the count, not a talent called 'count', and leaves /:id as it was", async () => {
      const producer = await makeProducer();
      const id = await makeTalent("Salma");
      expect(await count(producer)).toEqual({ exact: 1, maybe: 0 });
      await request(server)
        .get(`/v1/talents/${id}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .expect(200);
    });

    it("sits behind the search gate", async () => {
      const locked = await makeProducer({ canSearchTalent: false });
      const res = await request(server)
        .get("/v1/talents/count")
        .set("Authorization", `Bearer ${locked.token}`)
        .expect(403);
      expect(res.body.code).toBe("PRODUCER_NOT_APPROVED_FOR_SEARCH");
    });

    it("is for producers only", async () => {
      const user = await prisma.user.create({
        data: {
          phone: nextPhone(),
          role: "TALENT",
          roleConfirmedAt: new Date(),
          locale: "en",
        },
      });
      const token = (
        await tokens.issuePair({ userId: user.id, role: "TALENT" })
      ).accessToken;
      await request(server)
        .get("/v1/talents/count")
        .set("Authorization", `Bearer ${token}`)
        .expect(403);
    });

    it("answers 400 to a bad filter, as the search does", async () => {
      const producer = await makeProducer();
      await request(server)
        .get("/v1/talents/count?heightMin=190&heightMax=170")
        .set("Authorization", `Bearer ${producer.token}`)
        .expect(400);
    });
  });

  // ---------------------------------------------------------------------------
  // Each filter
  // ---------------------------------------------------------------------------

  describe("each filter alone", () => {
    it("governorate: any of those asked for", async () => {
      const producer = await makeProducer();
      await makeTalent("Cairene", { governorate: "Cairo", minutesAgo: 1 });
      await makeTalent("Gizan", { governorate: "Giza", minutesAgo: 2 });
      await makeTalent("Aswani", { governorate: "Aswan", minutesAgo: 3 });
      expect(await names(producer, { governorate: ["Cairo", "Giza"] })).toEqual(
        ["Cairene", "Gizan"],
      );
      expect(await names(producer, { governorate: "Aswan" })).toEqual([
        "Aswani",
      ]);
    });

    it("category: any of the types, each widened as before", async () => {
      const producer = await makeProducer();
      await makeTalent("Actor", { categories: ["ACTOR"], minutesAgo: 1 });
      await makeTalent("Voice", { categories: ["VOICE_OVER"], minutesAgo: 2 });
      await makeTalent("Fashion", {
        categories: ["FASHION_MODEL"],
        minutesAgo: 3,
      });
      await makeTalent("Creator", {
        categories: ["CONTENT_CREATOR"],
        minutesAgo: 4,
      });
      expect(
        await names(producer, { category: ["MODEL", "VOICE_OVER"] }),
      ).toEqual(["Voice", "Fashion"]);
    });

    it("skills: every skill asked for", async () => {
      const producer = await makeProducer();
      await makeTalent("Both", {
        skills: ["Fencing", "Juggling"],
        minutesAgo: 1,
      });
      await makeTalent("Fencer", { skills: ["Fencing"], minutesAgo: 2 });
      expect(
        await names(producer, { skills: ["Fencing", "Juggling"] }),
      ).toEqual(["Both"]);
      expect(await names(producer, { skills: "Fencing" })).toEqual([
        "Both",
        "Fencer",
      ]);
    });

    it("languages: on the list in any spelling or code, or as a language skill", async () => {
      const producer = await makeProducer();
      await makeTalent("Named", { languages: ["English"], minutesAgo: 1 });
      await makeTalent("Lower", { languages: ["english"], minutesAgo: 2 });
      await makeTalent("Coded", { languages: ["EN"], minutesAgo: 3 });
      // The seeded taxonomy's French skill (section sks_talk_0, LANG).
      const french = await prisma.skill.findFirstOrThrow({
        where: { labelEn: "French", section: { levels: "LANG" } },
      });
      await makeTalent("Picked", {
        languages: ["English"],
        skills: [french.value],
        minutesAgo: 4,
      });
      await makeTalent("Arabic", { languages: ["ARABIC"], minutesAgo: 5 });
      expect(await names(producer, { languages: "English" })).toEqual([
        "Named",
        "Lower",
        "Coded",
        "Picked",
      ]);
      expect(await names(producer, { languages: "French" })).toEqual([
        "Picked",
      ]);
      expect(
        await names(producer, { languages: ["English", "French"] }),
      ).toEqual(["Picked"]);
      expect(await names(producer, { languages: "Arabic" })).toEqual([
        "Arabic",
      ]);
    });

    it("dialects: every dialect asked for", async () => {
      const producer = await makeProducer();
      await makeTalent("Two", {
        dialects: ["SAIDI", "EGYPTIAN"],
        minutesAgo: 1,
      });
      await makeTalent("One", { dialects: ["SAIDI"], minutesAgo: 2 });
      expect(
        await names(producer, { dialects: ["SAIDI", "EGYPTIAN"] }),
      ).toEqual(["Two"]);
      expect(await names(producer, { dialects: "SAIDI" })).toEqual([
        "Two",
        "One",
      ]);
    });

    it("height, build and hair color: inside the range, any of the values", async () => {
      const producer = await makeProducer();
      await makeTalent("Tall", {
        heightCm: 185,
        build: "ATHLETIC",
        hairColor: "BLACK",
        minutesAgo: 1,
      });
      await makeTalent("Short", {
        heightCm: 160,
        build: "SLIM",
        hairColor: "BLONDE",
        minutesAgo: 2,
      });
      await makeTalent("Blank", { minutesAgo: 3 });
      expect(await names(producer, { heightMin: 170 })).toEqual(["Tall"]);
      expect(await names(producer, { heightMin: 150, heightMax: 170 })).toEqual(
        ["Short"],
      );
      expect(await names(producer, { build: ["SLIM", "ATHLETIC"] })).toEqual([
        "Tall",
        "Short",
      ]);
      expect(await names(producer, { hairColor: "BLONDE" })).toEqual(["Short"]);
    });

    it("free from: whoever is free on that day by the availability they show", async () => {
      const producer = await makeProducer();
      const asked = dayFromToday(10);
      const before = dayFromToday(5).date;
      const after = dayFromToday(20).date;
      await makeTalent("Open", { availabilityStatus: "OPEN", minutesAgo: 1 });
      await makeTalent("BusyThenFree", {
        availabilityStatus: "BUSY",
        busyUntil: before,
        minutesAgo: 2,
      });
      // Busy through the asked day itself: free only the day after.
      await makeTalent("BusyThroughDay", {
        availabilityStatus: "BUSY",
        busyUntil: asked.date,
        minutesAgo: 3,
      });
      await makeTalent("BusyTooLong", {
        availabilityStatus: "BUSY",
        busyUntil: after,
        minutesAgo: 4,
      });
      await makeTalent("LimitedFrom", {
        availabilityStatus: "LIMITED",
        availableFrom: asked.date,
        minutesAgo: 5,
      });
      await makeTalent("LimitedLater", {
        availabilityStatus: "LIMITED",
        availableFrom: after,
        minutesAgo: 6,
      });
      await makeTalent("AwayFrom", {
        availabilityStatus: "NOT_AVAILABLE",
        availableFrom: before,
        minutesAgo: 7,
      });
      await makeTalent("AwayNoDate", {
        availabilityStatus: "NOT_AVAILABLE",
        minutesAgo: 8,
      });
      await makeTalent("NotLooking", {
        availabilityStatus: "NOT_LOOKING",
        minutesAgo: 9,
      });
      await makeTalent("LimitedNoDate", {
        availabilityStatus: "LIMITED",
        minutesAgo: 10,
      });
      expect(await names(producer, { freeFrom: asked.day })).toEqual([
        "Open",
        "BusyThenFree",
        "LimitedFrom",
        "AwayFrom",
      ]);
      const maybe = await search(producer, {
        freeFrom: asked.day,
        includeMaybe: "true",
      });
      expect(maybe.items.slice(-1)).toEqual([
        expect.objectContaining({
          displayName: "LimitedNoDate",
          missing: ["FREE_FROM"],
        }),
      ]);
    });

    it("reel: a live video showreel only", async () => {
      const producer = await makeProducer();
      await makeTalent("Reel", { reel: "VIDEO", minutesAgo: 1 });
      await makeTalent("PhotoReel", { reel: "IMAGE", minutesAgo: 2 });
      await makeTalent("DeletedReel", { reel: "DELETED", minutesAgo: 3 });
      await makeTalent("NoReel", { minutesAgo: 4 });
      expect(await names(producer, { hasReel: "true" })).toEqual(["Reel"]);
    });
  });

  describe("filters combined", () => {
    it("ANDs the filters, any-of inside a list", async () => {
      const producer = await makeProducer();
      await makeTalent("Fit", {
        governorate: "Giza",
        categories: ["ACTOR"],
        skills: ["Fencing"],
        dialects: ["SAIDI"],
        heightCm: 175,
        reel: "VIDEO",
        minutesAgo: 1,
      });
      await makeTalent("WrongPlace", {
        governorate: "Aswan",
        categories: ["ACTOR"],
        skills: ["Fencing"],
        dialects: ["SAIDI"],
        heightCm: 175,
        reel: "VIDEO",
        minutesAgo: 2,
      });
      await makeTalent("NoReel", {
        governorate: "Cairo",
        categories: ["ACTOR"],
        skills: ["Fencing"],
        dialects: ["SAIDI"],
        heightCm: 175,
        minutesAgo: 3,
      });
      const params = {
        governorate: ["Cairo", "Giza"],
        category: "ACTOR",
        skills: "Fencing",
        dialects: "SAIDI",
        heightMin: 170,
        hasReel: "true",
      };
      expect(await names(producer, params)).toEqual(["Fit"]);
      expect(await count(producer, params)).toEqual({ exact: 1, maybe: 0 });
    });
  });

  // ---------------------------------------------------------------------------
  // Maybe rows
  // ---------------------------------------------------------------------------

  describe("includeMaybe", () => {
    async function seed() {
      await makeTalent("ExactOld", {
        heightCm: 180,
        build: "SLIM",
        minutesAgo: 30,
      });
      await makeTalent("ExactNew", {
        heightCm: 178,
        build: "AVERAGE",
        minutesAgo: 20,
      });
      await makeTalent("NoHeight", { build: "SLIM", minutesAgo: 1 });
      await makeTalent("NoBoth", { minutesAgo: 2 });
      // Blank on height but wrong on build: not a maybe.
      await makeTalent("WrongBuild", { build: "BROAD", minutesAgo: 3 });
      // Blank on height but in another governorate: not a maybe either.
      await makeTalent("Elsewhere", { governorate: "Aswan", minutesAgo: 4 });
      await makeTalent("TooShort", {
        heightCm: 150,
        build: "SLIM",
        minutesAgo: 5,
      });
    }
    const filters = {
      governorate: "Cairo",
      heightMin: 170,
      build: ["SLIM", "AVERAGE"],
    };

    it("finds exact matches only unless asked", async () => {
      const producer = await makeProducer();
      await seed();
      const page = await search(producer, filters);
      expect(page.items.map((i) => i.displayName)).toEqual([
        "ExactNew",
        "ExactOld",
      ]);
      expect(page.items.every((i) => i.missing === undefined)).toBe(true);
    });

    it("puts every exact match first, then the maybes naming what is blank", async () => {
      const producer = await makeProducer();
      await seed();
      const page = await search(producer, { ...filters, includeMaybe: "true" });
      expect(page.items.map((i) => [i.displayName, i.missing ?? null])).toEqual(
        [
          ["ExactNew", null],
          ["ExactOld", null],
          ["NoHeight", ["HEIGHT"]],
          ["NoBoth", ["HEIGHT", "BUILD"]],
        ],
      );
    });

    it("counts both, the maybes whether or not the search asks for them", async () => {
      const producer = await makeProducer();
      await seed();
      expect(await count(producer, filters)).toEqual({ exact: 2, maybe: 2 });
    });

    it("has no maybe for a filter that cannot be blank", async () => {
      const producer = await makeProducer();
      await seed();
      expect(
        await count(producer, { governorate: "Cairo", skills: "Fencing" }),
      ).toEqual({ exact: 0, maybe: 0 });
    });
  });

  // ---------------------------------------------------------------------------
  // Rules
  // ---------------------------------------------------------------------------

  describe("the rules, whatever is asked", () => {
    it("never finds or counts a deleted, hidden, unlisted or blocking profile", async () => {
      const producer = await makeProducer();
      const common = { governorate: "Cairo" as const };
      await makeTalent("Visible", { ...common, minutesAgo: 1 });
      await makeTalent("Deleted", { ...common, deletedAt: new Date() });
      await makeTalent("Moderated", { ...common, hiddenAt: new Date() });
      await makeTalent("Hidden", { ...common, visibility: "HIDDEN" });
      await makeTalent("Blocking", {
        ...common,
        blockedProducers: [producer.id],
      });
      // Blank on height: would be a maybe if the rules let it through.
      await makeTalent("DeletedBlank", { ...common, deletedAt: new Date() });
      await makeTalent("BlockingBlank", {
        ...common,
        blockedProducers: [producer.id],
      });
      for (const params of [
        { governorate: "Cairo" } as Params,
        { governorate: "Cairo", heightMin: 150, includeMaybe: "true" },
        { q: "e" },
      ]) {
        expect(await names(producer, params)).toEqual(["Visible"]);
      }
      expect(await count(producer, { governorate: "Cairo" })).toEqual({
        exact: 1,
        maybe: 0,
      });
      expect(await count(producer, { heightMin: 150 })).toEqual({
        exact: 0,
        maybe: 1,
      });
    });

    it("never finds an adult who hides their age and gave no playing age by age, even as a maybe", async () => {
      const producer = await makeProducer();
      await makeTalent("Shows", { dob: dobFor(30), minutesAgo: 1 });
      await makeTalent("Hides", { dob: dobFor(30), hideAge: true });
      await makeTalent("HidesPlays", {
        dob: dobFor(30),
        hideAge: true,
        playingAgeMin: 28,
        playingAgeMax: 32,
        minutesAgo: 2,
      });
      const params = {
        ageMin: 29,
        ageMax: 31,
        heightMin: 150,
        includeMaybe: "true",
      };
      expect(await names(producer, params)).toEqual(["Shows", "HidesPlays"]);
      expect(await count(producer, { ageMin: 29, ageMax: 31 })).toEqual({
        exact: 2,
        maybe: 0,
      });
      // A suggestion counts exact matches under the same rules: without the
      // skill, the age filter finds the same two.
      expect(
        await count(producer, {
          ageMin: 29,
          ageMax: 31,
          skills: "Fencing",
          suggest: "true",
        }),
      ).toEqual({
        exact: 0,
        maybe: 0,
        without: [{ filter: "skills", value: "Fencing", count: 2 }],
      });
    });

    it("never finds a minor without guardian consent, in the search or the count", async () => {
      const producer = await makeProducer();
      await makeTalent("Adult", { minutesAgo: 1 });
      await makeTalent("Minor", { dob: dobFor(15), isMinor: true });
      expect(await names(producer)).toEqual(["Adult"]);
      expect(await count(producer)).toEqual({ exact: 1, maybe: 0 });
    });

    it("keeps a hidden city hidden: found by governorate only, city null on every row, never by the city's name", async () => {
      const producer = await makeProducer();
      await makeTalent("Shown", {
        city: "Maadi",
        locationPrecision: "CITY",
        heightCm: 170,
        minutesAgo: 1,
      });
      await makeTalent("Hidden", {
        city: "Maadi",
        locationPrecision: "GOVERNORATE",
        minutesAgo: 2,
      });
      const rows = async (params: Params) =>
        (
          (await search(producer, params)).items as unknown as Array<{
            displayName: string;
            city: string | null;
            governorate: string;
            missing?: string[];
          }>
        ).map((r) => [r.displayName, r.city, r.governorate, r.missing ?? null]);

      // Found by governorate; the city stays null, on a maybe row too.
      expect(await rows({ governorate: "Cairo" })).toEqual([
        ["Shown", "Maadi", "Cairo", null],
        ["Hidden", null, "Cairo", null],
      ]);
      expect(await rows({ heightMin: 160, includeMaybe: "true" })).toEqual([
        ["Shown", "Maadi", "Cairo", null],
        ["Hidden", null, "Cairo", ["HEIGHT"]],
      ]);
      // The name search never reads the city, shown or hidden.
      expect(await names(producer, { q: "Maadi" })).toEqual([]);
      expect(await count(producer, { q: "Maadi" })).toEqual({
        exact: 0,
        maybe: 0,
      });
      expect(
        await count(producer, { q: "Maadi", heightMin: 160, suggest: "true" }),
      ).toEqual({ exact: 0, maybe: 0, without: [] });
    });
  });

  // ---------------------------------------------------------------------------
  // Count
  // ---------------------------------------------------------------------------

  describe("the count", () => {
    it("stops at 100", async () => {
      const producer = await makeProducer();
      const users = Array.from({ length: 105 }, () => ({
        phone: nextPhone(),
        role: "TALENT" as const,
        roleConfirmedAt: new Date(),
        locale: "en",
      }));
      await prisma.user.createMany({ data: users });
      const created = await prisma.user.findMany({
        where: { phone: { in: users.map((u) => u.phone) } },
        select: { id: true },
      });
      await prisma.talentProfile.createMany({
        data: created.map((u, i) => ({
          userId: u.id,
          displayName: `Bulk ${i}`,
          dob: dobFor(30),
          gender: "FEMALE" as const,
          city: "Cairo",
          governorate: "Cairo",
          categories: ["ACTOR" as const],
          languages: [],
          skills: [],
          dialects: [],
          openToTravel: false,
          heightCm: i % 2 === 0 ? 170 : null,
        })),
      });
      expect(await count(producer)).toEqual({ exact: 100, maybe: 0 });
      expect(await count(producer, { heightMin: 160 })).toEqual({
        exact: 53,
        maybe: 52,
      });
    });

    it("suggests the filters to drop on a zero, biggest first, never one that still gives 0", async () => {
      const producer = await makeProducer();
      await makeTalent("CairoFencer1", { skills: ["Fencing"] });
      await makeTalent("CairoFencer2", { skills: ["Fencing"] });
      await makeTalent("CairoFencer3", { skills: ["Fencing", "Juggling"] });
      await makeTalent("AswanReel", { governorate: "Aswan", reel: "VIDEO" });
      const params = {
        governorate: "Aswan",
        skills: ["Fencing", "Riding"],
        hasReel: "true",
        suggest: "true",
      };
      expect(await count(producer, params)).toEqual({
        exact: 0,
        maybe: 0,
        // Without governorate: still needs Riding, so 0 and left out.
        // Without Fencing: Aswan + Riding + reel = 0, left out.
        // Without Riding: Aswan + Fencing + reel = 0, left out.
        // Without hasReel: Aswan + both skills = 0, left out.
        without: [],
      });
      expect(
        await count(producer, {
          governorate: "Aswan",
          skills: "Fencing",
          suggest: "true",
        }),
      ).toEqual({
        exact: 0,
        maybe: 0,
        without: [
          { filter: "governorate", count: 3 },
          { filter: "skills", value: "Fencing", count: 1 },
        ],
      });
    });

    it("suggests nothing when anyone is found, exact or maybe", async () => {
      const producer = await makeProducer();
      await makeTalent("NoHeight");
      expect(
        await count(producer, { heightMin: 170, suggest: "true" }),
      ).toEqual({ exact: 0, maybe: 1 });
    });
  });

  // ---------------------------------------------------------------------------
  // Sorts and cursors
  // ---------------------------------------------------------------------------

  describe("sorts and cursors", () => {
    async function seed() {
      await makeTalent("ReadyActor", {
        categories: ["ACTOR"],
        readyTabs: ["ACTING"],
        completeness: 40,
        minutesAgo: 50,
      });
      await makeTalent("ReadyModel", {
        categories: ["FASHION_MODEL"],
        readyTabs: ["MODELING"],
        completeness: 90,
        minutesAgo: 40,
      });
      await makeTalent("FullNotReady", {
        categories: ["ACTOR"],
        completeness: 100,
        minutesAgo: 30,
      });
      await makeTalent("Recent", {
        categories: ["ACTOR"],
        completeness: 10,
        minutesAgo: 1,
      });
      await makeTalent("Middle", {
        categories: ["VOICE_OVER"],
        completeness: 60,
        minutesAgo: 20,
      });
    }

    it("keeps the order it always had: last active, ready first for a type with a tab", async () => {
      const producer = await makeProducer();
      await seed();
      expect(await names(producer)).toEqual([
        "Recent",
        "Middle",
        "FullNotReady",
        "ReadyModel",
        "ReadyActor",
      ]);
      expect(await names(producer, { category: "ACTOR" })).toEqual([
        "ReadyActor",
        "Recent",
        "FullNotReady",
      ]);
    });

    it("BEST_FIT: ready (for any tab without a type) first, then completeness", async () => {
      const producer = await makeProducer();
      await seed();
      expect(await names(producer, { sort: "BEST_FIT" })).toEqual([
        "ReadyModel",
        "ReadyActor",
        "FullNotReady",
        "Middle",
        "Recent",
      ]);
      expect(
        await names(producer, {
          sort: "BEST_FIT",
          category: ["ACTOR", "MODEL"],
        }),
      ).toEqual(["ReadyModel", "ReadyActor", "FullNotReady", "Recent"]);
    });

    it("RECENT: last active only", async () => {
      const producer = await makeProducer();
      await seed();
      expect(
        await names(producer, { sort: "RECENT", category: "ACTOR" }),
      ).toEqual(["Recent", "FullNotReady", "ReadyActor"]);
    });

    it.each<[string, Params]>([
      ["the plain order", {}],
      ["ready first", { category: "ACTOR" }],
      ["best fit", { sort: "BEST_FIT" }],
      ["recent", { sort: "RECENT" }],
      [
        "best fit with maybes",
        { sort: "BEST_FIT", heightMin: 150, includeMaybe: "true" },
      ],
    ])(
      "walks %s a page at a time without a skip or a repeat",
      async (_label, params) => {
        const producer = await makeProducer();
        await seed();
        // Two profiles tied on everything but id.
        const tie = new Date(Date.now() - 25 * 60_000);
        await makeTalent("TieA", {
          completeness: 60,
          lastActiveAt: tie,
          heightCm: 170,
        });
        await makeTalent("TieB", {
          completeness: 60,
          lastActiveAt: tie,
          heightCm: 172,
        });
        const all = await names(producer, params);
        expect(all.length).toBeGreaterThan(3);
        expect(await walk(producer, params, 2)).toEqual(all);
        expect(await walk(producer, params, 1)).toEqual(all);
      },
    );

    it("resumes a cursor minted before this phase", async () => {
      const producer = await makeProducer();
      await seed();
      const all = await search(producer);
      const second = all.items[1];
      const page = await search(producer, {
        limit: 2,
        cursor: encodeCursor({ id: second.id }),
      });
      expect(page.items.map((i) => i.displayName)).toEqual(
        all.items.slice(2, 4).map((i) => i.displayName),
      );
    });

    it("answers 400 to a cursor of another order", async () => {
      const producer = await makeProducer();
      await seed();
      const { nextCursor } = await search(producer, { limit: 2 });
      const res = await request(server)
        .get(
          `/v1/talents?${query({ limit: 2, sort: "RECENT", cursor: nextCursor ?? "" })}`,
        )
        .set("Authorization", `Bearer ${producer.token}`)
        .expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
    });
  });

  // ---------------------------------------------------------------------------
  // Name search
  // ---------------------------------------------------------------------------

  describe("name search", () => {
    it("finds Arabic names whatever alef, ya or ta marbuta is typed", async () => {
      const producer = await makeProducer();
      await makeTalent("أمينة", { minutesAgo: 1 });
      await makeTalent("Stage", { stageName: "هدى", minutesAgo: 2 });
      await makeTalent("إيمان", { minutesAgo: 3 });
      expect(await names(producer, { q: "امينه" })).toEqual(["أمينة"]);
      expect(await names(producer, { q: "أمينة" })).toEqual(["أمينة"]);
      expect(await names(producer, { q: "هدي" })).toEqual(["Stage"]);
      expect(await names(producer, { q: "ايمان" })).toEqual(["إيمان"]);
    });

    it("reads % and _ as letters, not wildcards", async () => {
      const producer = await makeProducer();
      await makeTalent("Nour");
      await makeTalent("100% Nour");
      expect(await names(producer, { q: "%" })).toEqual(["100% Nour"]);
      expect(await names(producer, { q: "_" })).toEqual([]);
    });
  });
});

// =============================================================================
// The roles feed: several types and governorates, and fitsMe.
// =============================================================================

describe("integration — roles feed lists and fitsMe", () => {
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
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
  });

  function nextPhone(): string {
    phoneSeq += 1;
    return `+2017${String(phoneSeq).padStart(8, "0")}`;
  }

  async function talentToken(
    data: Partial<Prisma.TalentProfileUncheckedCreateInput> | null,
  ): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    if (data) {
      await prisma.talentProfile.create({
        data: {
          displayName: "Salma",
          dob: dobFor(30),
          gender: "FEMALE",
          city: "Cairo",
          governorate: "Cairo",
          categories: ["ACTOR"],
          languages: [],
          skills: [],
          dialects: [],
          openToTravel: false,
          ...data,
          userId: user.id,
        },
      });
    }
    return (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
  }

  async function makeProject(governorate: string): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Mizan",
        companyType: "PRODUCTION_HOUSE",
        city: governorate,
        governorate,
        verified: true,
      },
    });
    const project = await prisma.project.create({
      data: {
        producerId: producer.id,
        title: "Lookbook",
        type: "COMMERCIAL",
        description: "A long enough description to satisfy the schema.",
        city: governorate,
        governorate,
        status: "PUBLISHED",
        firstPublishedAt: new Date(),
      },
    });
    return project.id;
  }

  async function makeRole(
    projectId: string,
    title: string,
    data: Partial<Prisma.RoleUncheckedCreateInput> = {},
  ): Promise<void> {
    await prisma.role.create({
      data: {
        projectId,
        title,
        headcount: 1,
        category: "ACTOR",
        categories: ["ACTOR"],
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A role description long enough.",
        ...data,
      },
    });
  }

  async function titles(token: string, params: Params): Promise<string[]> {
    const qs = new URLSearchParams({ sort: "NEWEST", limit: "50" });
    for (const [key, value] of Object.entries(params)) {
      for (const one of Array.isArray(value) ? value : [value]) {
        qs.append(key, String(one));
      }
    }
    const res = await request(server)
      .get(`/v1/discover/roles?${qs.toString()}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    return (res.body.items as Array<{ title: string }>)
      .map((r) => r.title)
      .sort();
  }

  it("finds roles in any of the governorates and of any of the types asked for", async () => {
    const token = await talentToken({});
    const cairo = await makeProject("Cairo");
    const giza = await makeProject("Giza");
    const aswan = await makeProject("Aswan");
    await makeRole(cairo, "CairoActor");
    await makeRole(giza, "GizaVoice", {
      category: "VOICE_OVER",
      categories: ["VOICE_OVER"],
    });
    await makeRole(aswan, "AswanActor");
    expect(await titles(token, { governorate: ["Cairo", "Giza"] })).toEqual([
      "CairoActor",
      "GizaVoice",
    ]);
    // EXTRA also finds ACTOR roles (matchingCategories), as one type did.
    expect(await titles(token, { category: ["VOICE_OVER", "EXTRA"] })).toEqual([
      "AswanActor",
      "CairoActor",
      "GizaVoice",
    ]);
    expect(await titles(token, { category: "VOICE_OVER" })).toEqual([
      "GizaVoice",
    ]);
  });

  it("fitsMe leaves out the roles that clash with the talent, blanks never clash", async () => {
    const token = await talentToken({ heightCm: 165, weightKg: 58 });
    const project = await makeProject("Cairo");
    await makeRole(project, "Open");
    await makeRole(project, "ForHer", {
      gender: "FEMALE",
      ageMin: 25,
      ageMax: 35,
      heightMinCm: 160,
      heightMaxCm: 170,
      weightMinKg: 50,
      weightMaxKg: 65,
    });
    await makeRole(project, "ForHim", { gender: "MALE" });
    await makeRole(project, "Older", { ageMin: 45 });
    await makeRole(project, "Shorter", { heightMaxCm: 160 });
    await makeRole(project, "Heavier", { weightMinKg: 80 });
    await makeRole(project, "OpenEnded", { ageMin: 20, heightMinCm: 150 });
    expect(await titles(token, { fitsMe: "true" })).toEqual([
      "ForHer",
      "Open",
      "OpenEnded",
    ]);
    expect(await titles(token, {})).toHaveLength(7);
  });

  it("fitsMe compares a playing age instead of the real age", async () => {
    const token = await talentToken({ playingAgeMin: 40, playingAgeMax: 50 });
    const project = await makeProject("Cairo");
    await makeRole(project, "Young", { ageMin: 20, ageMax: 30 });
    await makeRole(project, "Older", { ageMin: 45 });
    expect(await titles(token, { fitsMe: "true" })).toEqual(["Older"]);
  });

  it("ignores fitsMe for a caller with no talent profile", async () => {
    const token = await talentToken(null);
    const project = await makeProject("Cairo");
    await makeRole(project, "ForHim", { gender: "MALE" });
    expect(await titles(token, { fitsMe: "true" })).toEqual(["ForHim"]);
  });
});
