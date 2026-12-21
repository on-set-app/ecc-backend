// =============================================================================
// Privacy: producer talent search (GET /v1/talents) with an age range never
// matches an adult who hides their age and gave no playing age. Matched on
// dob, repeated searches (ageMin = ageMax = N) would pin down the age they
// hide. End to end against a real Postgres:
//   - such a talent is absent from every search with ageMin, ageMax or both,
//     and present in every search without one;
//   - a hidden-age adult with a playing age is matched on the playing age;
//   - a hidden-age minor (by flag or by dob) keeps real-age matching;
//   - an adult who shows their age is matched on dob, as before.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface TalentSpec {
  readonly name?: string;
  /** Real age in whole years; the dob sits half a year past the birthday. */
  readonly age: number;
  readonly hideAge?: boolean;
  readonly playing?: readonly [number, number];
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

describe("integration — hidden age in producer talent search", () => {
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
    return `+2018${String(phoneSeq).padStart(8, "0")}`;
  }

  async function makeTalent(spec: TalentSpec): Promise<string> {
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
    return talent.id;
  }

  async function producerToken(): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    await prisma.producerProfile.create({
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
    return (await tokens.issuePair({ userId: user.id, role: "PRODUCER" }))
      .accessToken;
  }

  async function foundIds(
    token: string,
    params: Record<string, string | number>,
  ): Promise<string[]> {
    const qs = new URLSearchParams({ limit: "50" });
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v));
    const res = await request(server)
      .get(`/v1/talents?${qs.toString()}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    return (res.body.items as Array<{ id: string }>).map((i) => i.id).sort();
  }

  /** Every age filter shape a producer can send that covers age 40. */
  const AGE_FILTERS_COVERING_40: ReadonlyArray<Record<string, number>> = [
    { ageMin: 40, ageMax: 40 },
    { ageMin: 13, ageMax: 99 },
    { ageMin: 18 },
    { ageMax: 99 },
    { ageMin: 40 },
    { ageMax: 40 },
  ];

  it("leaves a hidden-age adult with no playing age out of every age search", async () => {
    const token = await producerToken();
    const hidden = await makeTalent({ age: 40, hideAge: true });
    const shown = await makeTalent({ age: 40 });

    for (const filter of AGE_FILTERS_COVERING_40) {
      expect({ filter, ids: await foundIds(token, filter) }).toEqual({
        filter,
        ids: [shown],
      });
    }
    // Nor does any exact age around theirs.
    for (const n of [39, 40, 41]) {
      expect(await foundIds(token, { ageMin: n, ageMax: n })).not.toContain(
        hidden,
      );
    }
  });

  // With B4, a category that opens a profile tab (ACTOR → ACTING) lists the
  // ready group first, read in its own query and resumed by its own cursor.
  // The age rule must hold on every branch: the first page, a resume inside
  // the ready group, the fill from the not-ready group, and a resume inside
  // the not-ready group. Paging one row at a time walks all four.
  it("applies the same rule on every page of the ready-first order", async () => {
    const token = await producerToken();
    const base = Date.now();
    const talent = async (
      spec: TalentSpec,
      minutesAgo: number,
      ready: boolean,
    ): Promise<string> => {
      const id = await makeTalent(spec);
      await prisma.talentProfile.update({
        where: { id },
        data: {
          readyTabs: ready ? ["ACTING"] : [],
          lastActiveAt: new Date(base - minutesAgo * 60_000),
        },
      });
      return id;
    };
    // Not ready, and more recently active than every ready talent: the plain
    // order would list them first, the ready-first order after the ready group.
    // Each hidden-age adult sits where one branch would return it if that
    // branch dropped the age filter: hiddenTop is the first row the fill from
    // the not-ready group reads, readyHidden and hidden sit between two
    // matches, so a resume in either group reaches them.
    const hiddenTop = await talent({ age: 40, hideAge: true }, 0, false);
    const shown = await talent({ age: 40 }, 0.5, false);
    const readyShown = await talent({ age: 40 }, 1, true);
    const readyHidden = await talent({ age: 40, hideAge: true }, 2, true);
    const readyPlaying = await talent(
      { age: 55, hideAge: true, playing: [35, 45] },
      3,
      true,
    );
    const hidden = await talent({ age: 40, hideAge: true }, 4, false);
    const shownOlder = await talent({ age: 40 }, 5, false);

    const pageThrough = async (
      params: Record<string, string | number>,
    ): Promise<string[]> => {
      const ids: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page++) {
        const res = await request(server)
          .get("/v1/talents")
          .query({ ...params, category: "ACTOR", limit: 1 })
          .query(cursor ? { cursor } : {})
          .set("Authorization", `Bearer ${token}`)
          .expect(200);
        ids.push(...(res.body.items as Array<{ id: string }>).map((i) => i.id));
        cursor = res.body.nextCursor as string | null;
        if (!cursor) break;
      }
      return ids;
    };

    for (const filter of AGE_FILTERS_COVERING_40) {
      expect({ filter, ids: await pageThrough(filter) }).toEqual({
        filter,
        ids: [readyShown, readyPlaying, shown, shownOlder],
      });
    }
    // Without an age filter, both hidden-age talents are listed, in place.
    expect(await pageThrough({})).toEqual([
      readyShown,
      readyHidden,
      readyPlaying,
      hiddenTop,
      shown,
      hidden,
      shownOlder,
    ]);
  });

  it("still lists them in every search without an age filter", async () => {
    const token = await producerToken();
    const hidden = await makeTalent({
      name: "Mona Hidden",
      age: 40,
      hideAge: true,
    });
    const shown = await makeTalent({ name: "Mona Shown", age: 40 });

    expect(await foundIds(token, {})).toEqual([hidden, shown].sort());
    expect(await foundIds(token, { q: "mona" })).toEqual(
      [hidden, shown].sort(),
    );
    expect(
      await foundIds(token, { category: "ACTOR", gender: "FEMALE" }),
    ).toEqual([hidden, shown].sort());
  });

  it("matches a hidden-age adult with a playing age on it, never on the real age", async () => {
    const token = await producerToken();
    const hidden = await makeTalent({
      age: 50,
      hideAge: true,
      playing: [28, 34],
    });

    expect(await foundIds(token, { ageMin: 25, ageMax: 35 })).toEqual([hidden]);
    expect(await foundIds(token, { ageMin: 30, ageMax: 30 })).toEqual([hidden]);
    expect(await foundIds(token, { ageMax: 28 })).toEqual([hidden]);
    expect(await foundIds(token, { ageMin: 50, ageMax: 50 })).toEqual([]);
    expect(await foundIds(token, { ageMin: 45 })).toEqual([]);
  });

  it("keeps real-age matching for a hidden-age minor, by flag or by dob", async () => {
    const token = await producerToken();
    // A consented minor (the flag), and a legacy row whose dob says 16 while
    // the flag says adult. Both hide their age.
    const flagged = await makeTalent({
      age: 16,
      isMinor: true,
      consent: true,
      hideAge: true,
    });
    const byDob = await makeTalent({ age: 16, isMinor: false, hideAge: true });
    const both = [flagged, byDob].sort();

    expect(await foundIds(token, { ageMin: 15, ageMax: 17 })).toEqual(both);
    expect(await foundIds(token, { ageMin: 16, ageMax: 16 })).toEqual(both);
    expect(await foundIds(token, { ageMax: 17 })).toEqual(both);
    // An adult range leaves them out, as before.
    expect(await foundIds(token, { ageMin: 18 })).toEqual([]);
  });

  it("matches an adult who shows their age on dob, as before", async () => {
    const token = await producerToken();
    const shown = await makeTalent({ age: 40 });

    for (const filter of AGE_FILTERS_COVERING_40) {
      expect({ filter, ids: await foundIds(token, filter) }).toEqual({
        filter,
        ids: [shown],
      });
    }
    expect(await foundIds(token, { ageMin: 41 })).toEqual([]);
    expect(await foundIds(token, { ageMax: 39 })).toEqual([]);
    expect(await foundIds(token, { ageMin: 41, ageMax: 50 })).toEqual([]);
    expect(await foundIds(token, {})).toEqual([shown]);
  });
});
