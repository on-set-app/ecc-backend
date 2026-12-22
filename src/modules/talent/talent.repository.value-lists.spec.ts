import type { PrismaService } from "../../infra/prisma/prisma.service";

import {
  openableByProducer,
  TalentRepository,
  type TalentSearchFilter,
} from "./talent.repository";

// =============================================================================
// UX phase B3a — the producer search and the saved-talent rule below the
// service: VERIFIED_PRODUCERS talent is listed for a verified producer only,
// and the look and level filters are plain AND-ed facets that leave the
// existing rules (visibility, blocks, minors, age) as they are.
// =============================================================================

const FILTER: TalentSearchFilter = {
  limit: 20,
  requestingProducerId: "p1",
  producerVerified: false,
  // UX phase B7: switch off, so minors follow today's rule.
  minors: { switchOn: false, verifiedProducer: false },
};

type Where = Record<string, unknown> & { AND: unknown[] };

// UX phase B7: the minor rule leads the AND (minorReachableWhere); with the
// switch off, today's rule, never a guardian-managed profile.
const MINOR_RULE = {
  OR: [
    { isMinor: false },
    { guardianConsentStatus: "APPROVED", guardianSetupAt: null },
  ],
};

async function whereFor(filter: TalentSearchFilter): Promise<Where> {
  const talentProfile = { findMany: jest.fn().mockResolvedValue([]) };
  const repo = new TalentRepository({
    talentProfile,
  } as unknown as PrismaService);
  await repo.search(filter);
  return (talentProfile.findMany.mock.calls[0][0] as { where: Where }).where;
}

describe("TalentRepository.search — visibility (UX phase B3a)", () => {
  it("lists PUBLIC talent only for an unverified producer", async () => {
    expect((await whereFor(FILTER)).visibility).toEqual({ in: ["PUBLIC"] });
  });

  it("adds VERIFIED_PRODUCERS talent for a verified producer", async () => {
    expect(
      (await whereFor({ ...FILTER, producerVerified: true })).visibility,
    ).toEqual({ in: ["PUBLIC", "VERIFIED_PRODUCERS"] });
  });

  it("keeps the block and minor rules whoever searches", async () => {
    for (const producerVerified of [false, true]) {
      const where = await whereFor({ ...FILTER, producerVerified });
      expect(where.NOT).toEqual({ blockedProducers: { has: "p1" } });
      expect(where.AND[0]).toEqual(MINOR_RULE);
      expect(where.deletedAt).toBeNull();
      expect(where.hiddenAt).toBeNull();
    }
  });
});

describe("TalentRepository.search — look and level filters (UX phase B3a)", () => {
  it("adds nothing when no new filter is sent", async () => {
    const where = await whereFor(FILTER);
    for (const key of ["eyeColor", "hairColor", "build", "clothingSize"]) {
      expect(where).not.toHaveProperty(key);
    }
    expect(where.AND).toEqual([MINOR_RULE]);
  });

  it("matches each look filter exactly, alone and together", async () => {
    expect(await whereFor({ ...FILTER, eyeColor: "BLACK" })).toMatchObject({
      eyeColor: "BLACK",
    });
    expect(
      await whereFor({
        ...FILTER,
        eyeColor: "BLACK",
        hairColor: "BALD",
        build: "ATHLETIC",
        clothingSize: "M",
      }),
    ).toMatchObject({
      eyeColor: "BLACK",
      hairColor: "BALD",
      build: "ATHLETIC",
      clothingSize: "M",
    });
  });

  it("asks for a pick holding any accepted level, per level filter", async () => {
    const where = await whereFor({
      ...FILTER,
      skillLevels: [
        ["بطلاقة", "لغة أم"],
        ["معايا رخصة", "محترف"],
      ],
    });
    expect(where.AND).toEqual([
      MINOR_RULE,
      {
        OR: [
          { skillsDetailed: { array_contains: [{ level: "بطلاقة" }] } },
          { skillsDetailed: { array_contains: [{ level: "لغة أم" }] } },
        ],
      },
      {
        OR: [
          { skillsDetailed: { array_contains: [{ level: "معايا رخصة" }] } },
          { skillsDetailed: { array_contains: [{ level: "محترف" }] } },
        ],
      },
    ]);
  });

  it("keeps the name and age conditions beside the level filters", async () => {
    const where = await whereFor({
      ...FILTER,
      nameQuery: "mona",
      ageRange: { min: 20, max: 30 },
      skillLevels: [["معتمد"]],
    });
    expect(where.AND).toHaveLength(4);
    expect(where.AND[3]).toEqual({
      OR: [{ skillsDetailed: { array_contains: [{ level: "معتمد" }] } }],
    });
  });
});

describe("openableByProducer — visibility (UX phase B3a)", () => {
  const listed = (verified: boolean): unknown => {
    const where = openableByProducer({
      id: "p1",
      canSearchTalent: true,
      verified,
      minors: { switchOn: false, verifiedProducer: verified },
    });
    const [, openBy] = where.AND as [unknown, { OR: unknown[] }];
    return openBy.OR[0];
  };

  it("opens PUBLIC talent to any producer, VERIFIED_PRODUCERS to a verified one", () => {
    expect(listed(false)).toEqual({ visibility: { in: ["PUBLIC"] } });
    expect(listed(true)).toEqual({
      visibility: { in: ["PUBLIC", "VERIFIED_PRODUCERS"] },
    });
  });

  it("still opens any talent through a booking or a live application", () => {
    const where = openableByProducer({
      id: "p1",
      canSearchTalent: true,
      verified: false,
      minors: { switchOn: false, verifiedProducer: false },
    });
    const [, openBy] = where.AND as [unknown, { OR: unknown[] }];
    expect(openBy.OR).toHaveLength(3);
    expect(openBy.OR[1]).toHaveProperty("bookings");
    expect(openBy.OR[2]).toHaveProperty("applications");
  });
});
