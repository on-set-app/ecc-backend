import type { Project, Role } from "@prisma/client";

import { MATCH_TIER_STRONG } from "@shared";

import { GuardianMinors } from "../guardian/guardian-minors";

import { DiscoveryService, toMatchInput } from "./discovery.service";
import type {
  DiscoverableRoleRow,
  DiscoveryRepository,
} from "./discovery.repository";

// =============================================================================
// DiscoveryService — covers the read path:
//   1. Empty result → nextCursor null
//   2. Fewer than limit → nextCursor null
//   3. Exactly limit + 1 → nextCursor non-null + items capped at limit
//   4. Cursor passed through to repo
//   5. Filters passed through to repo (category / gender / governorate)
//   6. Mapper produces DiscoverRoleView shape with project embed
// =============================================================================

function makeRepo() {
  return {
    listOpen: jest.fn(),
    // ON-SET Phase 7 — best-match candidate window + saved drafts.
    listOpenCandidates: jest.fn(),
    findOpenById: jest.fn(),
    findApplicationStatus: jest.fn().mockResolvedValue(null),
    findApplicationStatusesForTalent: jest.fn().mockResolvedValue([]),
    findSavedRoleIds: jest.fn().mockResolvedValue(new Set<string>()),
    saveRole: jest.fn().mockResolvedValue(undefined),
    unsaveRole: jest.fn().mockResolvedValue(undefined),
    listSaved: jest.fn().mockResolvedValue([]),
    countSaved: jest.fn().mockResolvedValue(0),
    findSavedRolesDueForReminder: jest.fn().mockResolvedValue([]),
    markDeadlineNotified: jest.fn().mockResolvedValue(undefined),
  };
}

/**
 * A talent profile carrying the six attributes the role-fit scorer reads.
 * Defaults line up with makeRow's role so the baseline is a perfect match —
 * tests then perturb exactly one facet.
 */
function makeProfile(overrides: Record<string, unknown> = {}) {
  return {
    id: "t1",
    userId: "u1",
    categories: ["ACTOR"],
    skills: [],
    gender: "MALE",
    dialects: ["EGYPTIAN"],
    governorate: "Cairo",
    dob: new Date("1996-01-01T00:00:00Z"),
    // B4: ready for the Acting tab, so the not-ready cap stays out of the
    // way of the facet tests; the cap has its own test below.
    readyTabs: ["ACTING"],
    ...overrides,
  };
}

function makeTalents(profile: { id: string; userId: string } | null = null) {
  return {
    findByUserId: jest.fn().mockResolvedValue(profile),
  };
}

function makeEvents() {
  return { emitAsync: jest.fn() };
}

function makeRow(
  overrides: Partial<Role> & { id: string },
  project?: Partial<Project>,
): DiscoverableRoleRow {
  const base: Omit<Role, "id"> = {
    projectId: "pr1",
    title: "Lead role",
    headcount: 1,
    gender: "MALE",
    ageMin: 25,
    ageMax: 40,
    category: "ACTOR",
    requiredSkills: [],
    dialects: [],
    payStatus: "PAID",
    payAmountEgp: 50000,
    description: "Description text",
    closedAt: null,
    autoClosedAt: null,
    createdAt: new Date("2026-05-01T00:00:00Z"),
  } as unknown as Omit<Role, "id">;
  return {
    ...base,
    ...overrides,
    project: {
      id: "pr1",
      producerId: "p1",
      title: "Test Project",
      type: "FILM",
      typeKey: "FILM",
      description: "Project description",
      city: "Cairo",
      governorate: "Cairo",
      status: "PUBLISHED",
      shootStart: null,
      shootEnd: null,
      applyDeadline: null,
      moderatedAt: null,
      moderatedBy: null,
      rejectionReason: null,
      rolesFrozen: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
      // Producer joined by the repo include — embedded directly so the
      // mapper can read role.project.producer.{id,companyName,verified}.
      producer: {
        id: "p1",
        userId: "u-prod",
        companyName: "Test Studio",
        companyType: "studio",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
        canSearchTalent: true,
        firstProjectApprovedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
        website: null,
      },
      ...project,
    } as unknown as Project,
  } as unknown as DiscoverableRoleRow;
}

function makeService(
  talentProfile: { id: string; userId: string } | null = null,
  // B4: READINESS_MATCH_CAP, off by default as in production.
  opts: { readinessMatchCap?: boolean; guardianMinors?: boolean } = {},
) {
  const repo = makeRepo();
  const talents = makeTalents(talentProfile);
  const events = makeEvents();
  const config = {
    readiness: { matchCap: opts.readinessMatchCap === true },
  };
  const svc = new DiscoveryService(
    repo as unknown as DiscoveryRepository,
    talents as unknown as ConstructorParameters<typeof DiscoveryService>[1],
    events as unknown as ConstructorParameters<typeof DiscoveryService>[2],
    config as unknown as ConstructorParameters<typeof DiscoveryService>[3],
    GuardianMinors.fixed(opts.guardianMinors === true),
  );
  return { svc, repo, talents, events };
}

/** Just enough talent for toMatchInput. */
const FEED_TALENT = {
  id: "t1",
  userId: "u1",
  categories: ["ACTOR"],
  skills: [],
  gender: null,
  dob: null,
  dialects: [],
  governorate: null,
};

describe("DiscoveryService.listOpenRoles", () => {
  it("returns empty + null cursor when repo returns no rows", async () => {
    const { svc, repo } = makeService();
    repo.listOpen.mockResolvedValue([]);

    const result = await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST" });

    expect(result.items).toEqual([]);
    expect(result.nextCursor).toBeNull();
  });

  it("returns all items + null cursor when repo returns fewer than limit + 1", async () => {
    const { svc, repo } = makeService();
    repo.listOpen.mockResolvedValue([
      makeRow({ id: "r1" }),
      makeRow({ id: "r2" }),
    ]);

    const result = await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST" });

    expect(result.items).toHaveLength(2);
    expect(result.nextCursor).toBeNull();
  });

  it("caps at limit and emits nextCursor when repo returns limit + 1", async () => {
    const { svc, repo } = makeService();
    const rows = Array.from({ length: 21 }, (_, i) =>
      makeRow({ id: `r${i + 1}` }),
    );
    repo.listOpen.mockResolvedValue(rows);

    const result = await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST" });

    expect(result.items).toHaveLength(20);
    expect(result.nextCursor).not.toBeNull();
  });

  it("keeps producers the talent blocked out of both feed sorts", async () => {
    const { svc, repo } = makeService({
      ...FEED_TALENT,
      blockedProducers: ["p-blocked"],
    } as never);
    repo.listOpen.mockResolvedValue([]);
    repo.listOpenCandidates.mockResolvedValue([]);

    await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST" });
    await svc.listOpenRoles("u1", { limit: 20, sort: "MATCH" });

    expect(repo.listOpen).toHaveBeenCalledWith(
      expect.objectContaining({ excludeProducerIds: ["p-blocked"] }),
    );
    expect(repo.listOpenCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ excludeProducerIds: ["p-blocked"] }),
      expect.any(Number),
    );
  });

  it("sends no producer exclusion when the talent blocked nobody", async () => {
    const { svc, repo } = makeService({
      ...FEED_TALENT,
      blockedProducers: [],
    } as never);
    repo.listOpen.mockResolvedValue([]);

    await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST" });

    expect(repo.listOpen.mock.calls[0][0]).not.toHaveProperty(
      "excludeProducerIds",
    );
  });

  it("forwards filters to the repository (category / gender / governorate / cursor)", async () => {
    const { svc, repo } = makeService();
    repo.listOpen.mockResolvedValue([]);

    await svc.listOpenRoles("u1", {
      limit: 10,
      sort: "NEWEST",
      category: ["MODEL"],
      gender: "FEMALE",
      governorate: ["Alexandria"],
      // base64url-encoded `{id:"r-prev"}` cursor
      cursor: Buffer.from('{"id":"r-prev"}', "utf8").toString("base64url"),
    });

    expect(repo.listOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: 10,
        category: ["MODEL"],
        gender: "FEMALE",
        governorate: ["Alexandria"],
        cursorId: "r-prev",
      }),
    );
  });

  // Talent search phase: fitsMe compares each role with the caller's own
  // profile (toMatchInput) in the repository's WHERE.
  it("passes the talent to compare with for fitsMe, and nothing without it", async () => {
    const { svc, repo } = makeService({
      ...FEED_TALENT,
      gender: "FEMALE",
      dob: new Date("1996-01-10T00:00:00Z"),
      heightCm: 168,
    } as never);
    repo.listOpen.mockResolvedValue([]);

    await svc.listOpenRoles("u1", { limit: 10, sort: "NEWEST", fitsMe: true });
    await svc.listOpenRoles("u1", { limit: 10, sort: "NEWEST" });

    expect(repo.listOpen.mock.calls[0][0].fitsTalent).toMatchObject({
      gender: "FEMALE",
      heightCm: 168,
      age: expect.any(Number),
    });
    expect(repo.listOpen.mock.calls[1][0]).not.toHaveProperty("fitsTalent");
  });

  it("ignores fitsMe for a caller with no talent profile", async () => {
    const { svc, repo } = makeService(null);
    repo.listOpen.mockResolvedValue([]);
    await svc.listOpenRoles("u1", { limit: 10, sort: "NEWEST", fitsMe: true });
    expect(repo.listOpen.mock.calls[0][0]).not.toHaveProperty("fitsTalent");
  });

  it("maps role + project to DiscoverRoleView wire shape", async () => {
    const { svc, repo } = makeService();
    repo.listOpen.mockResolvedValue([
      makeRow(
        {
          id: "r1",
          title: "Hero role",
          payAmountEgp: 75000,
          description: "Detailed description",
        },
        { title: "Heroes Movie", type: "FILM", city: "Cairo" },
      ),
    ]);

    const result = await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST" });

    expect(result.items[0]).toEqual(
      expect.objectContaining({
        id: "r1",
        title: "Hero role",
        category: "ACTOR",
        gender: "MALE",
        ageMin: 25,
        ageMax: 40,
        payStatus: "PAID",
        payAmountEgp: 75000,
        headcount: 1,
        description: "Detailed description",
        project: expect.objectContaining({
          id: "pr1",
          title: "Heroes Movie",
          type: "FILM",
          city: "Cairo",
        }),
      }),
    );
  });

  it("passes undefined cursorId when no cursor provided", async () => {
    const { svc, repo } = makeService();
    repo.listOpen.mockResolvedValue([]);

    await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST" });

    expect(repo.listOpen).toHaveBeenCalledWith(
      expect.objectContaining({ cursorId: undefined }),
    );
  });
});

// =============================================================================
// ON-SET Phase 7 — best-match ranking, filters, cursors, saved drafts.
// =============================================================================

describe("DiscoveryService — sort=MATCH", () => {
  it("ranks a role the talent fits above one they do not", () => {
    // Guards against the ranking being a no-op. A sort that compiles and
    // returns rows in the order it received them looks identical to a
    // working one from the outside.
    const { svc, repo } = makeService(makeProfile());
    repo.listOpenCandidates.mockResolvedValue([
      makeRow({
        id: "poor",
        gender: "FEMALE",
        createdAt: new Date("2026-05-02"),
      }),
      makeRow({
        id: "good",
        gender: "MALE",
        createdAt: new Date("2026-05-01"),
      }),
    ]);

    return svc.listOpenRoles("u1", { limit: 20, sort: "MATCH" }).then((r) => {
      expect(r.items.map((i) => i.id)).toEqual(["good", "poor"]);
      expect(r.items[0].matchPct).toBeGreaterThan(r.items[1].matchPct!);
    });
  });

  // Production round 2 (decision 14): the feed scores the talent's own height
  // and weight against a role's look ranges, and a blank field costs nothing.
  it("scores the talent's height and weight against the role's look ranges", async () => {
    const range = {
      heightMinCm: 175,
      heightMaxCm: 190,
      weightMinKg: 70,
      weightMaxKg: 90,
    };
    const ranked = async (profile: Record<string, unknown>) => {
      const { svc, repo } = makeService(makeProfile(profile));
      repo.listOpenCandidates.mockResolvedValue([
        makeRow({ id: "look", ...range }),
      ]);
      const r = await svc.listOpenRoles("u1", { limit: 20, sort: "MATCH" });
      return r.items[0];
    };

    expect((await ranked({ heightCm: 180, weightKg: 80 })).matchPct).toBe(100);
    // Specified: category .28 + gender .15 + age .15 + location .10 +
    // height .03 + weight .03 = .74; missing both looks → .68 / .74 → 92%.
    expect((await ranked({ heightCm: 160, weightKg: 60 })).matchPct).toBe(92);
    expect((await ranked({ heightCm: null, weightKg: null })).matchPct).toBe(
      100,
    );
    expect(await ranked({ heightCm: 180, weightKg: 80 })).toMatchObject(range);
  });

  // Talent profile phase (B4): the stored ready tabs reach the scorer, but
  // only with READINESS_MATCH_CAP on.
  describe("readiness cap (READINESS_MATCH_CAP)", () => {
    const scored = async (readyTabs: string[], readinessMatchCap: boolean) => {
      const { svc, repo } = makeService(makeProfile({ readyTabs }), {
        readinessMatchCap,
      });
      repo.listOpenCandidates.mockResolvedValue([makeRow({ id: "fit" })]);
      const r = await svc.listOpenRoles("u1", { limit: 20, sort: "MATCH" });
      return r.items[0].matchPct;
    };

    it("on: caps a role one point under Strong for a talent not ready for its tab", async () => {
      expect(await scored(["ACTING"], true)).toBe(100);
      expect(await scored([], true)).toBe(MATCH_TIER_STRONG - 1);
      // Ready for another tab only: still not ready for this role's.
      expect(await scored(["MODELING"], true)).toBe(MATCH_TIER_STRONG - 1);
    });

    it("off: never caps, whatever is stored", async () => {
      expect(await scored(["ACTING"], false)).toBe(100);
      expect(await scored([], false)).toBe(100);
      expect(await scored(["MODELING"], false)).toBe(100);
    });
  });

  // Talent profile phase (B3): the talent's playing age replaces their real
  // age in the age facet when set. The role asks for 25–40.
  describe("playing age", () => {
    const ranked = async (profile: Record<string, unknown>) => {
      const { svc, repo } = makeService(makeProfile(profile));
      repo.listOpenCandidates.mockResolvedValue([makeRow({ id: "r1" })]);
      const r = await svc.listOpenRoles("u1", { limit: 20, sort: "MATCH" });
      return r.items[0];
    };
    // Specified: category .28 + gender .15 + age .15 + location .10 = .68;
    // missing age alone → .53 / .68 → 78%.
    const AGE_MISS = 78;
    const fifty = new Date("1976-01-01T00:00:00Z");

    it("scores a talent by playing age when their real age is outside", async () => {
      expect((await ranked({ dob: fifty })).matchPct).toBe(AGE_MISS);
      expect(
        (await ranked({ dob: fifty, playingAgeMin: 35, playingAgeMax: 45 }))
          .matchPct,
      ).toBe(100);
    });

    it("misses a talent whose playing age is outside although their real age fits", async () => {
      // makeProfile's dob makes them 30, inside 25–40.
      expect((await ranked({})).matchPct).toBe(100);
      expect(
        (await ranked({ playingAgeMin: 45, playingAgeMax: 55 })).matchPct,
      ).toBe(AGE_MISS);
    });

    it("scores a talent without a playing age on dob, as before", async () => {
      expect(
        (await ranked({ playingAgeMin: null, playingAgeMax: null })).matchPct,
      ).toBe(100);
      expect(
        (await ranked({ dob: fifty, playingAgeMin: null, playingAgeMax: null }))
          .matchPct,
      ).toBe(AGE_MISS);
    });

    it("never honours a minor's playing age: a minor is scored on dob", async () => {
      const sixteen = new Date();
      sixteen.setUTCFullYear(sixteen.getUTCFullYear() - 16);
      sixteen.setUTCMonth(sixteen.getUTCMonth() - 6);
      const minor = {
        dob: sixteen,
        isMinor: true,
        guardianConsentStatus: "APPROVED",
      };
      expect(
        (await ranked({ ...minor, playingAgeMin: 25, playingAgeMax: 35 }))
          .matchPct,
      ).toBe(AGE_MISS);
      expect((await ranked(minor)).matchPct).toBe(AGE_MISS);
      // An adult with the same playing age is scored on it.
      expect(
        (await ranked({ dob: fifty, playingAgeMin: 25, playingAgeMax: 35 }))
          .matchPct,
      ).toBe(100);
    });

    // The flag and the dob can disagree (a legacy row); a dob under 18 makes
    // a minor, as in the apply guard. Not reachable through the API (dob is
    // fixed at signup, which requires 18+), but this is about minors.
    it("treats a dob under 18 as a minor even when the flag says adult", async () => {
      const sixteen = new Date();
      sixteen.setUTCFullYear(sixteen.getUTCFullYear() - 16);
      sixteen.setUTCMonth(sixteen.getUTCMonth() - 6);
      const row = {
        dob: sixteen,
        isMinor: false,
        playingAgeMin: 20,
        playingAgeMax: 25,
      };
      // 20–25 touches the role's 25–40, so honouring it would score 100.
      expect((await ranked(row)).matchPct).toBe(AGE_MISS);
    });

    it("scores a hidden-age talent's own feed the same way, without exposing an age", async () => {
      // hideAge hides the age from other people; this score is the talent's own.
      const hidden = await ranked({ dob: fifty, hideAge: true });
      expect(hidden.matchPct).toBe(AGE_MISS);
      const hiddenPlaying = await ranked({
        dob: fifty,
        hideAge: true,
        playingAgeMin: 30,
        playingAgeMax: 40,
      });
      expect(hiddenPlaying.matchPct).toBe(100);
      for (const key of ["age", "ageYears", "dob", "playingAgeMin"]) {
        expect(hiddenPlaying).not.toHaveProperty(key);
      }
    });
  });

  it("does not reorder for pay — the two roles score identically", async () => {
    // The anti-pay-to-win rule at the service boundary. Both roles are the
    // same fit; only the money differs. Order must fall through to the
    // createdAt tiebreaker, not to the amount.
    const { svc, repo } = makeService(makeProfile());
    repo.listOpenCandidates.mockResolvedValue([
      makeRow({
        id: "cheap",
        payStatus: "UNPAID",
        payAmountEgp: null,
        createdAt: new Date("2026-05-02"),
      }),
      makeRow({
        id: "rich",
        payStatus: "PAID",
        payAmountEgp: 900000,
        createdAt: new Date("2026-05-01"),
      }),
    ]);

    const result = await svc.listOpenRoles("u1", { limit: 20, sort: "MATCH" });

    expect(result.items[0].matchPct).toBe(result.items[1].matchPct);
    // Newer first, because the scores tied — the amount never entered it.
    expect(result.items.map((i) => i.id)).toEqual(["cheap", "rich"]);
  });

  it("reports truncated when the candidate window fills", async () => {
    const { svc, repo } = makeService(makeProfile());
    // 201 rows = DISCOVER_MATCH_CANDIDATE_LIMIT + 1, the repo's "there is
    // more" signal.
    repo.listOpenCandidates.mockResolvedValue(
      Array.from({ length: 201 }, (_, i) => makeRow({ id: `r${i}` })),
    );

    const result = await svc.listOpenRoles("u1", { limit: 20, sort: "MATCH" });

    expect(result.truncated).toBe(true);
  });

  it("reports truncated false when every open role fits in the window", async () => {
    const { svc, repo } = makeService(makeProfile());
    repo.listOpenCandidates.mockResolvedValue([makeRow({ id: "r1" })]);

    const result = await svc.listOpenRoles("u1", { limit: 20, sort: "MATCH" });

    expect(result.truncated).toBe(false);
  });

  it("falls back to newest-first for a caller with no talent profile", async () => {
    // A producer peeking at the talent surface has nothing to be matched
    // against. Returning roles beats returning an error or an empty feed.
    const { svc, repo } = makeService(null);
    repo.listOpen.mockResolvedValue([makeRow({ id: "r1" })]);

    const result = await svc.listOpenRoles("u-prod", {
      limit: 20,
      sort: "MATCH",
    });

    expect(repo.listOpenCandidates).not.toHaveBeenCalled();
    expect(repo.listOpen).toHaveBeenCalled();
    expect(result.items[0].matchPct).toBeNull();
  });

  it("advances through the window by offset without repeating a row", async () => {
    const { svc, repo } = makeService(makeProfile());
    const rows = Array.from({ length: 5 }, (_, i) =>
      makeRow({ id: `r${i}`, createdAt: new Date(2026, 4, 10 - i) }),
    );
    repo.listOpenCandidates.mockResolvedValue(rows);

    const first = await svc.listOpenRoles("u1", { limit: 2, sort: "MATCH" });
    expect(first.nextCursor).not.toBeNull();

    const second = await svc.listOpenRoles("u1", {
      limit: 2,
      sort: "MATCH",
      cursor: first.nextCursor!,
    });

    const firstIds = first.items.map((i) => i.id);
    const secondIds = second.items.map((i) => i.id);
    expect(firstIds).toHaveLength(2);
    expect(secondIds).toHaveLength(2);
    expect(firstIds.some((id) => secondIds.includes(id))).toBe(false);
  });
});

describe("DiscoveryService — cursor / sort mismatch", () => {
  it("rejects a MATCH cursor replayed under sort=NEWEST", async () => {
    // Silently reinterpreting the offset as a keyset id would skip or
    // repeat rows at the exact moment the user flipped the sort pill.
    const { svc } = makeService(makeProfile());
    const matchCursor = Buffer.from(
      JSON.stringify({ id: "r1", sortValue: 20 }),
      "utf8",
    ).toString("base64url");

    await expect(
      svc.listOpenRoles("u1", {
        limit: 20,
        sort: "NEWEST",
        cursor: matchCursor,
      }),
    ).rejects.toThrow(/sort/i);
  });

  it("rejects a NEWEST cursor replayed under sort=MATCH", async () => {
    const { svc } = makeService(makeProfile());
    const keysetCursor = Buffer.from('{"id":"r1"}', "utf8").toString(
      "base64url",
    );

    await expect(
      svc.listOpenRoles("u1", {
        limit: 20,
        sort: "MATCH",
        cursor: keysetCursor,
      }),
    ).rejects.toThrow(/sort/i);
  });
});

describe("DiscoveryService — filters", () => {
  it("forwards q / payStatus / projectType to the repository", async () => {
    const { svc, repo } = makeService(makeProfile());
    repo.listOpenCandidates.mockResolvedValue([]);

    await svc.listOpenRoles("u1", {
      limit: 20,
      sort: "MATCH",
      q: "cairo",
      payStatus: "PAID",
      projectType: "FILM",
    });

    expect(repo.listOpenCandidates).toHaveBeenCalledWith(
      expect.objectContaining({
        q: "cairo",
        payStatus: "PAID",
        projectType: "FILM",
      }),
      200,
    );
  });

  it("narrows both sorts to one project when projectId is given", async () => {
    const { svc, repo } = makeService(makeProfile());
    repo.listOpenCandidates.mockResolvedValue([]);
    repo.listOpen.mockResolvedValue([]);

    await svc.listOpenRoles("u1", {
      limit: 50,
      sort: "MATCH",
      projectId: "p9",
    });
    await svc.listOpenRoles("u1", {
      limit: 50,
      sort: "NEWEST",
      projectId: "p9",
    });

    expect(repo.listOpenCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p9" }),
      200,
    );
    expect(repo.listOpen).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p9" }),
    );
  });

  it("sends no project narrowing without projectId", async () => {
    const { svc, repo } = makeService(makeProfile());
    repo.listOpen.mockResolvedValue([]);
    await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST" });
    expect(repo.listOpen.mock.calls[0][0]).not.toHaveProperty("projectId");
  });
});

describe("DiscoveryService — project type filters (round 4 set 3)", () => {
  it.each([[{ projectTypeKey: "TALK_SHOW" }], [{ projectTypeGroup: "tv" }]])(
    "forwards %o to the repository",
    async (facet) => {
      const { svc, repo } = makeService(makeProfile());
      repo.listOpen.mockResolvedValue([]);

      await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST", ...facet });

      expect(repo.listOpen).toHaveBeenCalledWith(
        expect.objectContaining(facet),
      );
    },
  );

  it("puts the type key on the project card next to the legacy type", async () => {
    const { svc, repo } = makeService(makeProfile());
    repo.listOpen.mockResolvedValue([makeRow({ id: "r1" })]);

    const result = await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST" });

    expect(result.items[0].project).toMatchObject({
      type: "FILM",
      typeKey: "FILM",
    });
  });
});

describe("DiscoveryService — saved drafts", () => {
  it("marks rows the talent has saved", async () => {
    const { svc, repo } = makeService(makeProfile());
    repo.listOpen.mockResolvedValue([
      makeRow({ id: "r1" }),
      makeRow({ id: "r2" }),
    ]);
    repo.findSavedRoleIds.mockResolvedValue(new Set(["r2"]));

    const result = await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST" });

    expect(result.items.find((i) => i.id === "r1")!.savedByMe).toBe(false);
    expect(result.items.find((i) => i.id === "r2")!.savedByMe).toBe(true);
  });

  it("reports the saved total on the drafts read and never on the feed", async () => {
    // The Drafts badge needs a count; the feed does not. Running a COUNT(*)
    // on every page of an infinite scroll to feed a badge nobody sees while
    // scrolling would be a real query for a decorative number.
    const { svc, repo } = makeService(makeProfile());
    repo.countSaved.mockResolvedValue(7);
    repo.listSaved.mockResolvedValue([{ role: makeRow({ id: "r1" }) }]);
    repo.listOpen.mockResolvedValue([makeRow({ id: "r1" })]);

    const drafts = await svc.listSavedRoles("u1", 20, undefined);
    const feed = await svc.listOpenRoles("u1", { limit: 20, sort: "NEWEST" });

    expect(drafts.total).toBe(7);
    expect(feed.total).toBeNull();
  });

  it("keeps a closed role in the drafts list, marked closed", async () => {
    // The whole point of the drafts read. A saved item that vanishes when
    // the call closes reads as data loss; one struck through reads as
    // information.
    const closed = new Date("2026-06-01T00:00:00Z");
    const { svc, repo } = makeService(makeProfile());
    repo.listSaved.mockResolvedValue([
      { role: makeRow({ id: "r-closed", closedAt: closed }) },
    ]);

    const result = await svc.listSavedRoles("u1", 20, undefined);

    expect(result.items).toHaveLength(1);
    expect(result.items[0].closedAt).toBe(closed.toISOString());
    expect(result.items[0].savedByMe).toBe(true);
  });

  it("refuses to save a role that is not open", async () => {
    const { svc, repo } = makeService(makeProfile());
    repo.findOpenById.mockResolvedValue(null);

    await expect(svc.saveRole("u1", "r-closed")).rejects.toThrow(/not found/i);
    expect(repo.saveRole).not.toHaveBeenCalled();
  });

  it("unsaves without checking whether the role is still open", async () => {
    // A role that closes while saved must still be removable, or it is
    // trapped in the talent's drafts forever.
    const { svc, repo } = makeService(makeProfile());
    repo.findOpenById.mockResolvedValue(null);

    await svc.unsaveRole("u1", "r-closed");

    expect(repo.unsaveRole).toHaveBeenCalledWith("t1", "r-closed");
    expect(repo.findOpenById).not.toHaveBeenCalled();
  });
});

describe("UX phase B7: which roles a reader sees", () => {
  const cases = [
    { switchOn: false, isMinor: true, audience: "ALL" },
    { switchOn: false, isMinor: false, audience: "ALL" },
    { switchOn: true, isMinor: true, audience: "KID_ONLY" },
    { switchOn: true, isMinor: false, audience: "NO_KID" },
  ] as const;

  it.each(cases)(
    "switch on=$switchOn, minor=$isMinor: role detail and save read $audience",
    async ({ switchOn, isMinor, audience }) => {
      const { svc, repo } = makeService(makeProfile({ isMinor }), {
        guardianMinors: switchOn,
      });
      repo.findOpenById.mockResolvedValue(null);

      await expect(svc.getOpenRole("u1", "r1")).rejects.toThrow(/not found/i);
      await expect(svc.saveRole("u1", "r1")).rejects.toThrow(/not found/i);

      expect(repo.findOpenById).toHaveBeenNthCalledWith(1, "r1", audience);
      expect(repo.findOpenById).toHaveBeenNthCalledWith(2, "r1", audience);
    },
  );

  it("saved-search alerts read adults' roles: ALL with the switch off, NO_KID with it on", async () => {
    for (const [switchOn, audience] of [
      [false, "ALL"],
      [true, "NO_KID"],
    ] as const) {
      const { svc, repo } = makeService(null, { guardianMinors: switchOn });
      const countWentLive = jest.fn().mockResolvedValue(0);
      Object.assign(repo, { countWentLive });
      await svc.countNewRolesForSearch(
        {},
        { blockedProducerIds: [] },
        { after: new Date(0), until: new Date() },
      );
      expect(countWentLive.mock.calls[0][0]).toMatchObject({ audience });
    }
  });
});

describe("DiscoveryService.sweepSavedRoleDeadlines", () => {
  const due = [
    {
      id: "s1",
      roleId: "r1",
      role: { title: "Lead", project: { title: "Cairo Nights" } },
      talent: { userId: "u-talent" },
    },
  ];

  it("stamps the rows BEFORE emitting, so a mid-fan-out crash cannot re-notify", async () => {
    const order: string[] = [];
    const { svc, repo, events } = makeService(makeProfile());
    repo.findSavedRolesDueForReminder.mockResolvedValue(due);
    repo.markDeadlineNotified.mockImplementation(async () => {
      order.push("stamp");
    });
    events.emitAsync.mockImplementation(() => {
      order.push("emit");
      return true;
    });

    const count = await svc.sweepSavedRoleDeadlines(new Date(), 500);

    expect(count).toBe(1);
    expect(order).toEqual(["stamp", "emit"]);
  });

  it("looks exactly 24 hours ahead", async () => {
    const now = new Date("2026-08-07T10:00:00Z");
    const { svc, repo } = makeService(makeProfile());
    await svc.sweepSavedRoleDeadlines(now, 500);

    expect(repo.findSavedRolesDueForReminder).toHaveBeenCalledWith(
      now,
      new Date("2026-08-08T10:00:00Z"),
      500,
    );
  });

  it("emits nothing and writes nothing when nothing is due", async () => {
    const { svc, repo, events } = makeService(makeProfile());
    const count = await svc.sweepSavedRoleDeadlines(new Date(), 500);

    expect(count).toBe(0);
    expect(repo.markDeadlineNotified).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Round 4 set 2 — the Calendar is gone. The feed keeps the deprecated
// `conflict` field for one release (the round-4 app parses it) and always
// sends null: nothing is checked for anyone.
// =============================================================================

describe("discover feed conflict field (deprecated)", () => {
  it("is null for a caller with no talent profile", async () => {
    const { svc, repo } = makeService(null);
    repo.listOpen.mockResolvedValue([makeRow({ id: "cr1" })]);

    const result = await svc.listOpenRoles("u-prod", {
      sort: "NEWEST",
      limit: 20,
    } as never);

    expect(result.items[0].conflict).toBeNull();
  });

  it("is null for a talent on every row", async () => {
    const { svc, repo } = makeService(makeProfile());
    repo.listOpen.mockResolvedValue([
      makeRow({ id: "cr2" }),
      makeRow({ id: "cr3" }),
    ]);

    const result = await svc.listOpenRoles("u1", {
      sort: "NEWEST",
      limit: 20,
    } as never);

    expect(result.items.map((item) => item.conflict)).toEqual([null, null]);
  });
});

// ON-SET 2 (T-05): the saved-search alert reads the feed's own query.
describe("DiscoveryService — saved-search alert reads", () => {
  it("counts with the feed's facets, the talent's blocks and the window", async () => {
    const { svc, repo } = makeService();
    const countWentLive = jest.fn().mockResolvedValue(4);
    Object.assign(repo, { countWentLive });
    const window = {
      after: new Date("2026-11-09T07:00:00Z"),
      until: new Date("2026-11-10T06:59:00Z"),
    };

    const n = await svc.countNewRolesForSearch(
      { category: "ACTOR", governorate: "Cairo", payStatus: "PAID" },
      { blockedProducerIds: ["p9"] },
      window,
    );

    expect(n).toBe(4);
    expect(countWentLive).toHaveBeenCalledWith(
      {
        category: "ACTOR",
        gender: undefined,
        governorate: "Cairo",
        q: undefined,
        payStatus: "PAID",
        projectType: undefined,
        projectTypeKey: undefined,
        projectTypeGroup: undefined,
        excludeProducerIds: ["p9"],
        audience: "ALL",
      },
      window,
    );
  });

  it("passes the early-exit window straight through", async () => {
    const { svc, repo } = makeService();
    const anyWentLive = jest.fn().mockResolvedValue(false);
    Object.assign(repo, { anyWentLive });
    const window = { after: new Date(0), until: new Date(1) };

    await expect(svc.anyRoleWentLive(window)).resolves.toBe(false);
    expect(anyWentLive).toHaveBeenCalledWith(window);
  });
});

// B3: toMatchInput hands the scorer a playing age only for an adult, by the
// flag and by the dob.
describe("toMatchInput — playing age", () => {
  const now = new Date("2026-12-21T12:00:00Z");
  const profile = (overrides: Record<string, unknown>) =>
    makeProfile({
      isMinor: false,
      playingAgeMin: 20,
      playingAgeMax: 25,
      ...overrides,
    }) as unknown as Parameters<typeof toMatchInput>[0];

  it("passes an adult's playing age", () => {
    const input = toMatchInput(
      profile({ dob: new Date("1990-03-01T00:00:00Z") }),
      { now },
    );
    expect(input).toMatchObject({
      age: 36,
      playingAgeMin: 20,
      playingAgeMax: 25,
    });
  });

  it("drops it when the flag says minor", () => {
    const input = toMatchInput(
      profile({ isMinor: true, dob: new Date("1990-03-01T00:00:00Z") }),
      { now },
    );
    expect(input).toMatchObject({ playingAgeMin: null, playingAgeMax: null });
  });

  it("drops it when the dob says under 18 and the flag disagrees", () => {
    const input = toMatchInput(
      profile({ dob: new Date("2010-06-15T00:00:00Z") }),
      { now },
    );
    expect(input).toMatchObject({
      age: 16,
      playingAgeMin: null,
      playingAgeMax: null,
    });
  });

  it("counts the 18th birthday itself as adult, a day before as minor", () => {
    expect(
      toMatchInput(profile({ dob: new Date("2008-12-21T00:00:00Z") }), {
        now,
      }),
    ).toMatchObject({ age: 18, playingAgeMin: 20 });
    expect(
      toMatchInput(profile({ dob: new Date("2008-12-22T00:00:00Z") }), {
        now,
      }),
    ).toMatchObject({ age: 17, playingAgeMin: null });
  });

  // B3 and B4 together: the readiness switch only adds readyTabs, and never
  // changes the age facet.
  it("adds readyTabs only with the readiness cap on, ages unchanged", () => {
    const row = profile({
      dob: new Date("1990-03-01T00:00:00Z"),
      readyTabs: ["ACTING"],
    });
    const off = toMatchInput(row, { now });
    const on = toMatchInput(row, { now, readinessCap: true });
    expect(off).not.toHaveProperty("readyTabs");
    expect(on).toMatchObject({ readyTabs: ["ACTING"] });
    const { readyTabs: _unused, ...rest } = on;
    expect(rest).toEqual(off);
  });
});

// UX phase B3a: the feed scores a role's look and level criteria against the
// talent's own values and skill-pick levels, and reads legacy values mapped.
describe("DiscoveryService — UX phase B3a criteria", () => {
  const CRITERIA = { eyeColor: "BLACK", languageLevel: "بطلاقة" } as const;

  const ranked = async (profile: Record<string, unknown>) => {
    const { svc, repo } = makeService(makeProfile(profile));
    repo.listOpenCandidates.mockResolvedValue([
      makeRow({ id: "crit", ...CRITERIA } as unknown as Partial<Role> & {
        id: string;
      }),
    ]);
    const r = await svc.listOpenRoles("u1", { limit: 20, sort: "MATCH" });
    return r.items[0]!;
  };

  it("gives a full match to a talent who meets every criterion", async () => {
    const item = await ranked({
      eyeColor: "BLACK",
      skillsDetailed: [{ skill: "انجليزي", level: "لغة أم" }],
    });
    expect(item.matchPct).toBe(100);
    expect(item).toMatchObject(CRITERIA);
  });

  it("scores lower for a talent who meets neither", async () => {
    const full = (
      await ranked({
        eyeColor: "BLACK",
        skillsDetailed: [{ skill: "انجليزي", level: "لغة أم" }],
      })
    ).matchPct!;
    const miss = (
      await ranked({
        eyeColor: "BROWN",
        skillsDetailed: [{ skill: "انجليزي", level: "متوسط" }],
      })
    ).matchPct!;
    expect(miss).toBeLessThan(full);
  });

  it("does not hold a blank eye colour against the talent", async () => {
    const blank = await ranked({
      eyeColor: null,
      skillsDetailed: [{ skill: "انجليزي", level: "بطلاقة" }],
    });
    expect(blank.matchPct).toBe(100);
  });

  // Shipped builds know MALE/FEMALE/OTHER on a role.
  it("gives a role's gender on the list shipped builds know", async () => {
    const { svc, repo } = makeService(makeProfile());
    repo.listOpenCandidates.mockResolvedValue([
      makeRow({ id: "old", gender: "OTHER" } as unknown as Partial<Role> & {
        id: string;
      }),
      makeRow({
        id: "new",
        gender: "NON_BINARY",
      } as unknown as Partial<Role> & {
        id: string;
      }),
    ]);
    const r = await svc.listOpenRoles("u1", { limit: 20, sort: "MATCH" });
    expect(r.items.map((item) => item.gender)).toEqual(["OTHER", "OTHER"]);
  });

  it("hands the scorer a talent's look, pick levels and stored gender", () => {
    const input = toMatchInput(
      makeProfile({
        gender: "OTHER",
        eyeColor: "BLACK",
        hairColor: null,
        build: "SLIM",
        clothingSize: "M",
        skillsDetailed: [
          { skill: "انجليزي", level: "بطلاقة" },
          { skill: "عود" },
          { skill: "سواقة", level: "محترف" },
        ],
      }) as unknown as Parameters<typeof toMatchInput>[0],
    );
    expect(input).toMatchObject({
      gender: "OTHER",
      eyeColor: "BLACK",
      hairColor: null,
      build: "SLIM",
      clothingSize: "M",
      skillLevels: ["بطلاقة", "محترف"],
    });
  });

  it("reads malformed skill picks as no levels", () => {
    const input = toMatchInput(
      makeProfile({ skillsDetailed: "oops" }) as unknown as Parameters<
        typeof toMatchInput
      >[0],
    );
    expect(input.skillLevels).toEqual([]);
  });
});
