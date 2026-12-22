import type { PrismaService } from "../../infra/prisma/prisma.service";
import { roleAudienceWhere } from "../guardian/minor-reach";

import { DiscoveryRepository } from "./discovery.repository";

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

  // B7 review: switch on, a save is reminded only while its role is open to
  // the talent who saved it (the feed's audience, with the owner's badge).
  it("switch on: adds the saver's audience; off: no audience filter", async () => {
    const prisma = {
      savedRole: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const repo = new DiscoveryRepository(prisma as unknown as PrismaService);
    const now = new Date("2026-07-14T21:50:00.000Z");
    const until = new Date("2026-07-15T21:50:00.000Z");

    await repo.findSavedRolesDueForReminder(now, until, 500);
    await repo.findSavedRolesDueForReminder(now, until, 500, {
      guardianMinors: true,
    });

    const [off, on] = prisma.savedRole.findMany.mock.calls.map(
      (call) => call[0].where,
    );
    expect(off).not.toHaveProperty("AND");
    expect(on.AND).toEqual([
      {
        OR: [
          {
            talent: { isMinor: true },
            role: roleAudienceWhere("KID_ONLY", now),
          },
          {
            talent: { isMinor: false },
            role: roleAudienceWhere("NO_KID", now),
          },
        ],
      },
    ]);
    const { AND: _and, ...rest } = on;
    expect(rest).toEqual(off);
  });
});

// =============================================================================
// Round 4 set 3 (§1.2): the WHERE that listOpen builds for a category facet
// expands the category with the shared matching rule (matchingCategories).
// =============================================================================

describe("DiscoveryRepository — listOpen category WHERE", () => {
  async function whereFor(
    category: "MODEL" | "FASHION_MODEL" | "VOICE_OVER",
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

  it("also finds MODEL roles when filtering on one kind", async () => {
    expect((await whereFor("FASHION_MODEL")).categories).toEqual({
      hasSome: ["FASHION_MODEL", "MODEL"],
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
