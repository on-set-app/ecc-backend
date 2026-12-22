import type { PrismaService } from "../../infra/prisma/prisma.service";

import { DiscoveryRepository, roleFitsWhere } from "./discovery.repository";

// =============================================================================
// The feed hides ended shoots between hourly sweeps. "Ended" is the end of
// the last shoot day in Cairo, not the T00:00Z instant shootEnd is stored at
// — a role must stay listed (and appliable) throughout its last shoot day.
// =============================================================================

describe("DiscoveryRepository — ended-shoot filter", () => {
  afterEach(() => jest.useRealTimers());

  it("keeps a role whose last shoot day is today in Cairo", async () => {
    // 2026-07-15T20:30Z is 23:30 on the 15th in Cairo (UTC+3).
    jest.useFakeTimers({ now: new Date("2026-07-15T20:30:00.000Z") });
    const prisma = { role: { findMany: jest.fn().mockResolvedValue([]) } };
    const repo = new DiscoveryRepository(prisma as unknown as PrismaService);

    await repo.listOpen({ limit: 10 });

    const where = prisma.role.findMany.mock.calls[0][0].where;
    expect(where.project.AND).toContainEqual({
      OR: [
        { shootEnd: null },
        // ended ⇔ shootEnd < start of today (Cairo) — so listed ⇔ shootEnd ≥ it.
        { shootEnd: { gte: new Date("2026-07-14T21:00:00.000Z") } },
      ],
    });
  });
});

// =============================================================================
// Round 4 set 3 (contract §3.5): project type facets. The legacy value reads
// Project.type (always the key's legacyType); a key or group slug reads the
// key. Unknown values are passed through and simply match nothing.
// =============================================================================

describe("DiscoveryRepository — project type facets", () => {
  async function whereFor(facets: Record<string, string>) {
    const prisma = { role: { findMany: jest.fn().mockResolvedValue([]) } };
    const repo = new DiscoveryRepository(prisma as unknown as PrismaService);
    await repo.listOpen({ limit: 10, ...facets });
    return prisma.role.findMany.mock.calls[0][0].where.project;
  }

  it("filters the legacy value on Project.type", async () => {
    const where = await whereFor({ projectType: "TV" });
    expect(where.type).toBe("TV");
    expect(where.typeKey).toBeUndefined();
  });

  it("filters one key on Project.typeKey", async () => {
    const where = await whereFor({ projectTypeKey: "TALK_SHOW" });
    expect(where.typeKey).toBe("TALK_SHOW");
    expect(where.type).toBeUndefined();
  });

  it("filters a group by its slug through the type", async () => {
    const where = await whereFor({ projectTypeGroup: "tv" });
    expect(where.typeEntry).toEqual({ group: { slug: "tv" } });
  });

  it("adds nothing without a type facet", async () => {
    const where = await whereFor({});
    expect(where).not.toHaveProperty("type");
    expect(where).not.toHaveProperty("typeKey");
    expect(where).not.toHaveProperty("typeEntry");
  });
});

// =============================================================================
// Production round 4 (G): the apply deadline is a Cairo calendar day. A role
// stays listed through its whole deadline day, and the saved-call reminder
// fires when that day ends within the next 24 hours.
// =============================================================================

describe("DiscoveryRepository — apply-deadline filter", () => {
  afterEach(() => jest.useRealTimers());

  it("keeps a role whose apply deadline is today in Cairo", async () => {
    // 2026-07-15T20:30Z is 23:30 on the 15th in Cairo (UTC+3).
    jest.useFakeTimers({ now: new Date("2026-07-15T20:30:00.000Z") });
    const prisma = { role: { findMany: jest.fn().mockResolvedValue([]) } };
    const repo = new DiscoveryRepository(prisma as unknown as PrismaService);

    await repo.listOpen({ limit: 10 });

    const where = prisma.role.findMany.mock.calls[0][0].where;
    expect(where.project.AND).toContainEqual({
      OR: [
        { applyDeadline: null },
        { applyDeadline: { gte: new Date("2026-07-14T21:00:00.000Z") } },
      ],
    });
  });
});

describe("DiscoveryRepository.findSavedRolesDueForReminder", () => {
  it("picks saves whose deadline day ends inside the window (Cairo days)", async () => {
    const prisma = {
      savedRole: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const repo = new DiscoveryRepository(prisma as unknown as PrismaService);
    // 00:50 on the 15th in Cairo (UTC+3), looking 24 hours ahead: the only
    // deadline day that closes in that window is the 15th itself.
    const now = new Date("2026-07-14T21:50:00.000Z");
    const until = new Date("2026-07-15T21:50:00.000Z");

    await repo.findSavedRolesDueForReminder(now, until, 500);

    const where = prisma.savedRole.findMany.mock.calls[0][0].where;
    expect(where.role.project.applyDeadline).toEqual({
      gte: new Date("2026-07-14T21:00:00.000Z"),
      lt: new Date("2026-07-15T21:00:00.000Z"),
    });
  });
});

// =============================================================================
// Round 4 set 3 (§1.2): the WHERE that listOpen builds for a category facet
// expands the category with the shared matching rule (matchingCategories).
// =============================================================================

describe("DiscoveryRepository — listOpen category WHERE", () => {
  async function whereFor(
    category: "MODEL" | "FASHION_MODEL" | "VOICE_OVER" | "ACTOR" | "EXTRA",
  ): Promise<{ categories?: unknown }> {
    const prisma = { role: { findMany: jest.fn().mockResolvedValue([]) } };
    const repo = new DiscoveryRepository(prisma as unknown as PrismaService);
    await repo.listOpen({ category, limit: 10 });
    return prisma.role.findMany.mock.calls[0][0].where;
  }

  it("finds roles for any modeling kind when filtering on MODEL", async () => {
    expect((await whereFor("MODEL")).categories).toEqual({
      hasSome: [
        "MODEL",
        "FASHION_MODEL",
        "BEAUTY_MODEL",
        "FITNESS_MODEL",
        "PARTS_MODEL",
      ],
    });
  });

  it("finds every modeling role when filtering on one kind (all read as Model)", async () => {
    expect((await whereFor("FASHION_MODEL")).categories).toEqual({
      hasSome: [
        "FASHION_MODEL",
        "BEAUTY_MODEL",
        "FITNESS_MODEL",
        "PARTS_MODEL",
        "MODEL",
      ],
    });
  });

  it("finds Extra roles when filtering on Actor, and the other way round", async () => {
    expect((await whereFor("ACTOR")).categories).toEqual({
      hasSome: ["ACTOR", "EXTRA"],
    });
    expect((await whereFor("EXTRA")).categories).toEqual({
      hasSome: ["EXTRA", "ACTOR"],
    });
  });

  it("keeps other types an exact match", async () => {
    expect((await whereFor("VOICE_OVER")).categories).toEqual({
      hasSome: ["VOICE_OVER"],
    });
  });

  it("narrows to one project when projectId is given (round 4 set 3)", async () => {
    const prisma = { role: { findMany: jest.fn().mockResolvedValue([]) } };
    const repo = new DiscoveryRepository(prisma as unknown as PrismaService);
    await repo.listOpen({ projectId: "p9", limit: 10 });
    const where = prisma.role.findMany.mock.calls[0][0].where;
    expect(where.projectId).toBe("p9");
    // The open-role predicate still applies on top.
    expect(where.closedAt).toBeNull();
    expect(where.project).toMatchObject({ status: "PUBLISHED" });
  });

  it("leaves the facet out when no category is asked for", async () => {
    const prisma = { role: { findMany: jest.fn().mockResolvedValue([]) } };
    const repo = new DiscoveryRepository(prisma as unknown as PrismaService);
    await repo.listOpen({ limit: 10 });
    expect(prisma.role.findMany.mock.calls[0][0].where).not.toHaveProperty(
      "categories",
    );
  });
});

// =============================================================================
// Talent search phase: the feed takes several types and governorates (any of
// them), and fitsMe drops the roles that clash with the talent.
// =============================================================================

describe("DiscoveryRepository — several types and governorates", () => {
  async function whereFor(facets: Record<string, unknown>) {
    const prisma = { role: { findMany: jest.fn().mockResolvedValue([]) } };
    const repo = new DiscoveryRepository(prisma as unknown as PrismaService);
    await repo.listOpen({ ...facets, limit: 10 } as never);
    return prisma.role.findMany.mock.calls[0][0].where;
  }

  it("finds a role of any type asked for, each widened as before", async () => {
    expect(
      (await whereFor({ category: ["ACTOR", "VOICE_OVER"] })).categories,
    ).toEqual({ hasSome: ["ACTOR", "EXTRA", "VOICE_OVER"] });
  });

  it("finds a role in any governorate asked for, one kept an exact match", async () => {
    expect(
      (await whereFor({ governorate: ["Cairo", "Giza"] })).project,
    ).toMatchObject({ governorate: { in: ["Cairo", "Giza"] } });
    expect((await whereFor({ governorate: ["Cairo"] })).project).toMatchObject({
      governorate: "Cairo",
    });
    // A saved search stores one value; it reads the same.
    expect((await whereFor({ governorate: "Cairo" })).project).toMatchObject({
      governorate: "Cairo",
    });
  });

  it("adds no fit condition without a talent to compare with", async () => {
    const where = await whereFor({});
    expect(where.AND).toHaveLength(1);
  });
});

describe("roleFitsWhere (fitsMe)", () => {
  const TALENT = {
    gender: "FEMALE" as const,
    age: 30,
    playingAgeMin: null,
    playingAgeMax: null,
    heightCm: null,
    weightKg: null,
  };

  it("keeps roles open to anyone and roles for the talent's gender", () => {
    expect(roleFitsWhere(TALENT)[0]).toEqual({
      OR: [{ gender: null }, { gender: { in: ["FEMALE"] } }],
    });
    // OTHER finds the roles for NON_BINARY too (roleGendersFound).
    expect(
      (
        roleFitsWhere({ ...TALENT, gender: "OTHER" })[0] as {
          OR: [unknown, { gender: { in: string[] } }];
        }
      ).OR[1].gender.in,
    ).toEqual(expect.arrayContaining(["OTHER", "NON_BINARY"]));
  });

  it("compares the real age with the role's range, a blank end open", () => {
    expect(roleFitsWhere(TALENT).slice(1)).toEqual([
      { OR: [{ ageMin: null }, { ageMin: { lte: 30 } }] },
      { OR: [{ ageMax: null }, { ageMax: { gte: 30 } }] },
    ]);
  });

  it("uses the playing range instead when the talent gives one", () => {
    expect(
      roleFitsWhere({ ...TALENT, playingAgeMin: 22, playingAgeMax: 28 }).slice(
        1,
      ),
    ).toEqual([
      { OR: [{ ageMin: null }, { ageMin: { lte: 28 } }] },
      { OR: [{ ageMax: null }, { ageMax: { gte: 22 } }] },
    ]);
  });

  it("adds height and weight only when the talent gave them", () => {
    expect(roleFitsWhere({ ...TALENT, age: null })).toHaveLength(1);
    expect(
      roleFitsWhere({ ...TALENT, age: null, heightCm: 170, weightKg: 60 }),
    ).toEqual([
      expect.anything(),
      { OR: [{ heightMinCm: null }, { heightMinCm: { lte: 170 } }] },
      { OR: [{ heightMaxCm: null }, { heightMaxCm: { gte: 170 } }] },
      { OR: [{ weightMinKg: null }, { weightMinKg: { lte: 60 } }] },
      { OR: [{ weightMaxKg: null }, { weightMaxKg: { gte: 60 } }] },
    ]);
  });

  it("goes into the feed's WHERE beside the audience rule", async () => {
    const prisma = { role: { findMany: jest.fn().mockResolvedValue([]) } };
    const repo = new DiscoveryRepository(prisma as unknown as PrismaService);
    await repo.listOpen({ fitsTalent: TALENT, limit: 10 });
    const where = prisma.role.findMany.mock.calls[0][0].where;
    expect(where.AND.slice(1)).toEqual(roleFitsWhere(TALENT));
  });
});
