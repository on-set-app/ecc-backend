// =============================================================================
// Talent profile phase (B3) — playing-age matching, end to end against a real
// Postgres:
//   - producer talent search (GET /v1/talents ageMin/ageMax) matches a talent
//     with a playing age when the two ranges overlap, and a talent without
//     one on dob exactly as before; one open end alone works both ways;
//   - a minor's playing age is never honoured: a consented minor, or a row
//     whose dob says under 18 while the flag says adult, is matched on dob,
//     in search and in the feed;
//   - the name search and the minor-consent rule still apply next to it, a
//     hidden age stays hidden on the search row, and a hidden-age talent with
//     a playing age can't be found by searching their real age;
//   - the discover feed's match score reads the playing age from the profile.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface SearchItem {
  id: string;
  ageBucket: string | null;
}

interface TalentSpec {
  readonly name?: string;
  /** Real age in whole years; the dob sits half a year past the birthday. */
  readonly age: number;
  readonly playing?: readonly [number, number];
  readonly hideAge?: boolean;
  readonly isMinor?: boolean;
  /** Guardian consent APPROVED (a minor is searchable only with it). */
  readonly consent?: boolean;
}

/** A dob that makes someone `age` today, far from any birthday boundary. */
function dobFor(age: number): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCFullYear(d.getUTCFullYear() - age);
  d.setUTCMonth(d.getUTCMonth() - 6);
  return d;
}

describe("integration — playing-age matching (B3)", () => {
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
    spec: TalentSpec,
  ): Promise<{ talentId: string; token: string }> {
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
        userId: user.id,
        displayName: spec.name ?? `Talent ${phoneSeq}`,
        dob: dobFor(spec.age),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
        hideAge: spec.hideAge ?? false,
        isMinor: spec.isMinor ?? false,
        guardianConsentStatus: spec.consent ? "APPROVED" : null,
        playingAgeMin: spec.playing?.[0] ?? null,
        playingAgeMax: spec.playing?.[1] ?? null,
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
    return { talentId: talent.id, token };
  }

  async function makeProducer(): Promise<{
    producerId: string;
    token: string;
  }> {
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
        canSearchTalent: true,
      },
    });
    const token = (
      await tokens.issuePair({ userId: user.id, role: "PRODUCER" })
    ).accessToken;
    return { producerId: producer.id, token };
  }

  async function search(
    token: string,
    params: Record<string, string | number>,
  ): Promise<Map<string, SearchItem>> {
    const qs = new URLSearchParams({ limit: "50" });
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v));
    const res = await request(server)
      .get(`/v1/talents?${qs.toString()}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    return new Map(
      (res.body.items as SearchItem[]).map((item) => [item.id, item]),
    );
  }

  async function foundIds(
    token: string,
    params: Record<string, string | number>,
  ): Promise<string[]> {
    return [...(await search(token, params)).keys()].sort();
  }

  describe("producer talent search", () => {
    it("matches by playing age when set, and by dob otherwise", async () => {
      const { token } = await makeProducer();
      // Real age 50, plays 28–34: excluded by real age, found by playing age.
      const playsYounger = await makeTalent({ age: 50, playing: [28, 34] });
      // Real age 30, plays 45–55: found by real age, excluded by playing age.
      const playsOlder = await makeTalent({ age: 30, playing: [45, 55] });
      // No playing age: dob, exactly as before.
      const thirty = await makeTalent({ age: 30 });
      const fifty = await makeTalent({ age: 50 });

      expect(await foundIds(token, { ageMin: 25, ageMax: 35 })).toEqual(
        [playsYounger.talentId, thirty.talentId].sort(),
      );
      expect(await foundIds(token, { ageMin: 45, ageMax: 60 })).toEqual(
        [playsOlder.talentId, fifty.talentId].sort(),
      );
      // No age filter: everyone, playing age or not.
      expect(await foundIds(token, {})).toEqual(
        [
          playsYounger.talentId,
          playsOlder.talentId,
          thirty.talentId,
          fifty.talentId,
        ].sort(),
      );
    });

    it("counts a partial overlap and touching edges, not a disjoint range", async () => {
      const { token } = await makeProducer();
      const lowEdge = await makeTalent({ age: 60, playing: [18, 25] });
      const lowOverlap = await makeTalent({ age: 60, playing: [20, 27] });
      const highOverlap = await makeTalent({ age: 60, playing: [33, 45] });
      const highEdge = await makeTalent({ age: 60, playing: [35, 40] });
      await makeTalent({ age: 30, playing: [18, 24] });
      await makeTalent({ age: 30, playing: [36, 40] });

      expect(await foundIds(token, { ageMin: 25, ageMax: 35 })).toEqual(
        [
          lowEdge.talentId,
          lowOverlap.talentId,
          highOverlap.talentId,
          highEdge.talentId,
        ].sort(),
      );
    });

    it("treats a search with only ageMin or only ageMax as open on the other end", async () => {
      const { token } = await makeProducer();
      const plays28to34 = await makeTalent({ age: 50, playing: [28, 34] });
      const plays45to55 = await makeTalent({ age: 30, playing: [45, 55] });
      const thirty = await makeTalent({ age: 30 });
      const fifty = await makeTalent({ age: 50 });

      // ageMin alone: playingAgeMax >= 40, or real age >= 40.
      expect(await foundIds(token, { ageMin: 40 })).toEqual(
        [plays45to55.talentId, fifty.talentId].sort(),
      );
      // ageMax alone: playingAgeMin <= 30, or real age <= 30.
      expect(await foundIds(token, { ageMax: 30 })).toEqual(
        [plays28to34.talentId, thirty.talentId].sort(),
      );
      // Touching on the open side.
      expect(await foundIds(token, { ageMin: 34 })).toEqual(
        [plays28to34.talentId, plays45to55.talentId, fifty.talentId].sort(),
      );
      expect(await foundIds(token, { ageMax: 45 })).toEqual(
        [plays28to34.talentId, plays45to55.talentId, thirty.talentId].sort(),
      );
    });

    it("keeps the name search and the minor-consent rule next to the age range", async () => {
      const { token } = await makeProducer();
      const nour = await makeTalent({
        name: "Nour Adel",
        age: 50,
        playing: [28, 34],
      });
      await makeTalent({ name: "Salma Fathy", age: 50, playing: [28, 34] });
      await makeTalent({ name: "Nour Hany", age: 50 });
      // A minor without approved guardian consent stays out, playing age or not.
      await makeTalent({ age: 16, isMinor: true, playing: [25, 30] });

      expect(
        await foundIds(token, { ageMin: 25, ageMax: 35, q: "nour" }),
      ).toEqual([nour.talentId]);
      expect(await foundIds(token, { ageMin: 25, ageMax: 35 })).toHaveLength(2);
    });

    it("never honours a consented minor's playing age: they are matched on dob", async () => {
      const { token } = await makeProducer();
      // 16, guardian consent on file (searchable), plays 18–25.
      const minor = await makeTalent({
        age: 16,
        isMinor: true,
        consent: true,
        playing: [18, 25],
      });
      const adult = await makeTalent({ age: 50, playing: [18, 25] });

      // An adult range: the playing age would overlap, the real age doesn't.
      expect(await foundIds(token, { ageMin: 20, ageMax: 30 })).toEqual([
        adult.talentId,
      ]);
      expect(await foundIds(token, { ageMin: 18 })).toEqual([adult.talentId]);
      // On real age the consented minor is found, as before B3.
      expect(await foundIds(token, { ageMin: 15, ageMax: 17 })).toEqual([
        minor.talentId,
      ]);
      expect(await foundIds(token, { ageMax: 17 })).toEqual([minor.talentId]);
    });

    // The flag and the dob disagree (a legacy row): a dob under 18 is enough.
    it("treats a dob under 18 as a minor even when the flag says adult", async () => {
      const { token } = await makeProducer();
      const legacy = await makeTalent({
        age: 16,
        isMinor: false,
        playing: [20, 25],
      });
      const adult = await makeTalent({ age: 50, playing: [20, 25] });

      expect(await foundIds(token, { ageMin: 18 })).toEqual([adult.talentId]);
      expect(await foundIds(token, { ageMin: 20, ageMax: 30 })).toEqual([
        adult.talentId,
      ]);
      expect(await foundIds(token, { ageMin: 15, ageMax: 17 })).toEqual([
        legacy.talentId,
      ]);
    });

    it("does not find a hidden-age talent with a playing age by their real age", async () => {
      const { token } = await makeProducer();
      const hidden = await makeTalent({
        age: 50,
        playing: [28, 34],
        hideAge: true,
      });

      expect(await foundIds(token, { ageMin: 50, ageMax: 50 })).toEqual([]);
      expect(await foundIds(token, { ageMin: 28, ageMax: 28 })).toEqual([
        hidden.talentId,
      ]);
    });

    it("keeps a hidden real age hidden on a row found by playing age", async () => {
      const { token } = await makeProducer();
      const hidden = await makeTalent({
        age: 50,
        playing: [28, 34],
        hideAge: true,
      });
      const shown = await makeTalent({ age: 50, playing: [28, 34] });

      const rows = await search(token, { ageMin: 25, ageMax: 35 });
      expect(rows.get(hidden.talentId)).toHaveProperty("ageBucket", null);
      for (const key of ["age", "dob", "ageYears"]) {
        expect(rows.get(hidden.talentId)).not.toHaveProperty(key);
      }
      // The bucket still shows the real age for a talent who shows it.
      expect(rows.get(shown.talentId)?.ageBucket).toBe("45-54");
    });
  });

  describe("discover feed match score", () => {
    async function openRole(ages: {
      ageMin: number | null;
      ageMax: number | null;
    }): Promise<string> {
      const { producerId } = await makeProducer();
      const project = await prisma.project.create({
        data: {
          producerId,
          title: "Lookbook",
          type: "COMMERCIAL",
          description: "A long enough description to satisfy the schema.",
          city: "Cairo",
          governorate: "Cairo",
          status: "PUBLISHED",
          firstPublishedAt: new Date(),
        },
      });
      const role = await prisma.role.create({
        data: {
          projectId: project.id,
          title: "Lead",
          headcount: 1,
          category: "ACTOR",
          categories: ["ACTOR"],
          requiredSkills: [],
          dialects: [],
          payStatus: "PAID",
          payAmountEgp: 5000,
          description: "A role description long enough.",
          ...ages,
        },
      });
      return role.id;
    }

    async function matchPct(token: string, roleId: string): Promise<number> {
      const res = await request(server)
        .get("/v1/discover/roles?sort=MATCH&limit=50")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      const item = (
        res.body.items as Array<{ id: string; matchPct: number }>
      ).find((i) => i.id === roleId);
      if (!item) throw new Error(`role ${roleId} not in the feed`);
      return item.matchPct;
    }

    // Category .28 + location .10 + age .15 specified (no gender on the
    // role): a miss on age alone is .38 / .53 → 72%.
    const AGE_MISS = 72;

    it("scores the role's age range against the playing age when set", async () => {
      const roleId = await openRole({ ageMin: 25, ageMax: 35 });
      const playsYounger = await makeTalent({ age: 50, playing: [30, 40] });
      const playsOlder = await makeTalent({ age: 30, playing: [40, 50] });

      expect(await matchPct(playsYounger.token, roleId)).toBe(100);
      expect(await matchPct(playsOlder.token, roleId)).toBe(AGE_MISS);
    });

    it("scores a talent without a playing age on dob, as before", async () => {
      const roleId = await openRole({ ageMin: 25, ageMax: 35 });
      const thirty = await makeTalent({ age: 30 });
      const fifty = await makeTalent({ age: 50 });

      expect(await matchPct(thirty.token, roleId)).toBe(100);
      expect(await matchPct(fifty.token, roleId)).toBe(AGE_MISS);
    });

    it("scores a minor on dob, never on their playing age", async () => {
      const roleId = await openRole({ ageMin: 25, ageMax: 35 });
      const minor = await makeTalent({
        age: 16,
        isMinor: true,
        consent: true,
        playing: [25, 30],
      });
      const adult = await makeTalent({ age: 50, playing: [25, 30] });

      expect(await matchPct(minor.token, roleId)).toBe(AGE_MISS);
      expect(await matchPct(adult.token, roleId)).toBe(100);
    });

    it("scores a row whose dob says under 18 on dob, whatever the flag says", async () => {
      const roleId = await openRole({ ageMin: 25, ageMax: 35 });
      const legacy = await makeTalent({
        age: 16,
        isMinor: false,
        playing: [25, 30],
      });

      expect(await matchPct(legacy.token, roleId)).toBe(AGE_MISS);
    });

    it("treats an open role end as unbounded", async () => {
      const roleId = await openRole({ ageMin: 40, ageMax: null });
      const reaches = await makeTalent({ age: 20, playing: [30, 40] });
      const short = await makeTalent({ age: 60, playing: [30, 39] });

      expect(await matchPct(reaches.token, roleId)).toBe(100);
      expect(await matchPct(short.token, roleId)).toBe(AGE_MISS);
    });
  });
});
