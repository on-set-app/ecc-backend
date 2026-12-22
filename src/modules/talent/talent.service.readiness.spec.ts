import type { EventEmitter2 } from "@nestjs/event-emitter";

import {
  CreateTalentProfileInput,
  TalentCountQuery,
  TalentCountResult,
  TalentSearchQuery,
  UpdateTalentProfileInput,
} from "@shared";

import { ValidationError } from "../../common/errors/app-error";
import { ProducerNotApprovedForSearchError } from "../../common/errors/domain-errors";
import { encodeCursor } from "../../common/pagination/cursor";
import type { ProducerRepository } from "../producer/producer.repository";
import type { SkillPickValidator } from "../skill-taxonomy/skill-picks";
import { GuardianMinors } from "../guardian/guardian-minors";

import { TalentService } from "./talent.service";
import { ProjectTypeTaxonomyService } from "../project-type-taxonomy/project-type-taxonomy.service";
import type { TalentRepository } from "./talent.repository";

// =============================================================================
// Talent profile phase (B4) — the service side of readiness: which writes
// stamp sectionsSavedAt and the owner view's credit count. Talent search
// phase: the producer search's order, cursors, "maybe" rows and count.
// =============================================================================

const NOW = new Date("2026-12-19T10:00:00.000Z");

beforeAll(() => {
  jest.useFakeTimers({ now: NOW });
});
afterAll(() => {
  jest.useRealTimers();
});

function make(current: Record<string, unknown> | null = { id: "t1" }) {
  const repo = {
    findByUserId: jest.fn().mockResolvedValue(
      current && {
        userId: "u1",
        categories: ["ACTOR"],
        skills: [],
        dismissedPrompts: [],
        voiceActingBackFlaggedAt: null,
        mediaAssets: [],
        ...current,
      },
    ),
    create: jest.fn(async (data: Record<string, unknown>) => ({
      id: "t1",
      ...data,
    })),
    update: jest.fn(
      async (
        _id: string,
        data: Record<string, unknown>,
        _opts?: { stampSections?: readonly string[] },
      ) => ({ id: "t1", ...data }),
    ),
    searchPage: jest.fn(),
    searchPosition: jest.fn(),
    countMatches: jest.fn(),
    countWithout: jest.fn(),
    countReadinessCredits: jest.fn().mockResolvedValue(2),
  };
  const producers = {
    findByUserId: jest
      .fn()
      .mockResolvedValue({ id: "p1", userId: "u1", canSearchTalent: true }),
  };
  const svc = new TalentService(
    repo as unknown as TalentRepository,
    producers as unknown as ProducerRepository,
    { emitAsync: jest.fn() } as unknown as EventEmitter2,
    { resolve: jest.fn() } as unknown as SkillPickValidator,
    GuardianMinors.fixed(false),
    { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
  );
  return { svc, repo, producers };
}

const CREATE_BASE = {
  displayName: "Salma",
  gender: "FEMALE",
  dob: "1998-03-01T00:00:00.000Z",
  governorate: "Cairo",
  categories: ["COMMERCIAL_TALENT"],
};

describe("TalentService — sectionsSavedAt stamps (B4)", () => {
  it("stamps on create every section the body carries, [] included", async () => {
    const { svc, repo } = make(null);
    await svc.createForUser(
      "u1",
      CreateTalentProfileInput.parse({
        ...CREATE_BASE,
        lookChanges: [],
        notOpenTo: ["مايوه"],
      }),
    );
    expect(repo.create.mock.calls[0][0].sectionsSavedAt).toEqual({
      lookChanges: NOW.toISOString(),
      notOpenTo: NOW.toISOString(),
    });
  });

  it("writes no stamps on a create that carries no section", async () => {
    const { svc, repo } = make(null);
    await svc.createForUser("u1", CreateTalentProfileInput.parse(CREATE_BASE));
    expect(repo.create.mock.calls[0][0]).not.toHaveProperty("sectionsSavedAt");
  });

  it("asks the repository to stamp the sections an update carries", async () => {
    const { svc, repo } = make({ id: "t1", recentBrands: [] });
    await svc.updateOwn(
      "u1",
      UpdateTalentProfileInput.parse({
        recentBrands: [],
        lookChanges: [],
        displayName: "Salma",
      }),
    );
    expect(repo.update.mock.calls[0][2]).toEqual({
      stampSections: ["lookChanges", "recentBrands"],
    });
  });

  it("stamps an unchanged value too: carrying the key is the answer", async () => {
    const { svc, repo } = make({ id: "t1", notOpenTo: ["مايوه"] });
    await svc.updateOwn(
      "u1",
      UpdateTalentProfileInput.parse({ notOpenTo: ["مايوه"] }),
    );
    expect(repo.update.mock.calls[0][2]).toEqual({
      stampSections: ["notOpenTo"],
    });
  });

  it("stamps a null write: null erases to [] and still answers the section", async () => {
    const { svc, repo } = make({ id: "t1", recentBrands: [], notOpenTo: [] });
    await svc.updateOwn(
      "u1",
      UpdateTalentProfileInput.parse({ recentBrands: null, notOpenTo: null }),
    );
    expect(repo.update.mock.calls[0][1]).toMatchObject({
      recentBrands: [],
      notOpenTo: [],
    });
    expect(repo.update.mock.calls[0][2]).toEqual({
      stampSections: ["recentBrands", "notOpenTo"],
    });
  });

  it("stamps recentBrands when every entry is out of the window and dropped", async () => {
    const { svc, repo } = make({ id: "t1", recentBrands: [] });
    await svc.updateOwn(
      "u1",
      UpdateTalentProfileInput.parse({
        recentBrands: [{ category: "TELECOM", month: "2025-01" }],
      }),
    );
    expect(repo.update.mock.calls[0][1]).toMatchObject({ recentBrands: [] });
    expect(repo.update.mock.calls[0][2]).toEqual({
      stampSections: ["recentBrands"],
    });
  });

  it("stamps nothing on an update without the keys", async () => {
    const { svc, repo } = make();
    await svc.updateOwn("u1", UpdateTalentProfileInput.parse({ bio: "Hi" }));
    expect(repo.update.mock.calls[0][2]).toEqual({ stampSections: [] });
  });
});

/** A row the mapper can render: just what the owner view reads. */
const PROBE_PROFILE = {
  id: "t1",
  userId: "u1",
  displayName: "Salma",
  dob: new Date("1998-03-01T00:00:00Z"),
  gender: "FEMALE",
  city: "Cairo",
  governorate: "Cairo",
  categories: ["ACTOR"],
  skills: [],
  languages: [],
  dialects: [],
  heightCm: null,
  bio: null,
  hideAge: false,
  isMinor: false,
  visibility: "PUBLIC",
  locationPrecision: "CITY",
  blockedProducers: [],
  completeness: 50,
  openToTravel: false,
  playingAgeMin: 20,
  playingAgeMax: 28,
  training: [],
  sectionsSavedAt: {},
  readyTabs: [],
  lastActiveAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  deletedAt: null,
  mediaAssets: [],
};

describe("TalentService.ownerView (B4)", () => {
  it("passes the credit count to the live readiness", async () => {
    const { svc, repo } = make();
    repo.countReadinessCredits.mockResolvedValue(1);
    const view = await svc.ownerView(PROBE_PROFILE as never);
    expect(repo.countReadinessCredits).toHaveBeenCalledWith("t1");
    expect(view.readiness).toEqual([
      expect.objectContaining({
        tab: "ACTING",
        items: expect.arrayContaining([{ key: "credit", done: true }]),
      }),
    ]);
  });
});

describe("TalentService.search — order, cursors and maybe rows", () => {
  /** cuid-shaped ids: a cursor's id must look like one. */
  const cid = (name: string) => name.padEnd(24, "0");
  const ID = { a: cid("a"), b: cid("b"), c: cid("c") };
  const row = (id: string, readyTabs: string[], minutesAgo: number) => ({
    id,
    userId: `u-${id}`,
    displayName: id,
    categories: ["ACTOR"],
    gender: "FEMALE",
    city: "Cairo",
    governorate: "Cairo",
    visibility: "PUBLIC",
    languages: [],
    dialects: [],
    skills: [],
    bio: null,
    heightCm: null as number | null,
    build: null as string | null,
    hairColor: null as string | null,
    availabilityStatus: "OPEN",
    availableFrom: null as Date | null,
    isMinor: false,
    blockedProducers: [],
    hideAge: false,
    locationPrecision: "CITY",
    completeness: 50,
    dob: new Date("2000-01-01"),
    lastActiveAt: new Date(NOW.getTime() - minutesAgo * 60_000),
    mediaAssets: [],
    openToTravel: false,
    readyTabs,
  });
  type Row = ReturnType<typeof row>;
  const hit = (talent: Row, position: unknown[], exact = true) => ({
    talent,
    exact,
    position,
  });
  const query = (extra: Record<string, unknown>) =>
    TalentSearchQuery.parse({ limit: 2, ...extra });
  const payload = (cursor: string | null) =>
    JSON.parse(Buffer.from(cursor ?? "", "base64url").toString("utf8"));

  it("keeps the order the search always had without a type or sort", async () => {
    const { svc, repo } = make();
    repo.searchPage.mockResolvedValue([]);
    await svc.search("u1", query({}));
    expect(repo.searchPage).toHaveBeenCalledWith(
      expect.anything(),
      { sort: "DEFAULT", maybe: false, readyTabs: null },
      undefined,
      2,
    );
  });

  it("puts talent ready for a picked type's tab first, any of several types", async () => {
    const { svc, repo } = make();
    repo.searchPage.mockResolvedValue([]);
    await svc.search("u1", query({ category: "ACTOR" }));
    await svc.search("u1", query({ category: "CONTENT_CREATOR" }));
    await svc.search("u1", query({ category: ["ACTOR", "MODEL", "EXTRA"] }));
    expect(repo.searchPage.mock.calls.map((call) => call[1])).toEqual([
      { sort: "DEFAULT", maybe: false, readyTabs: ["ACTING"] },
      // A type that opens no tab: the plain order.
      { sort: "DEFAULT", maybe: false, readyTabs: null },
      { sort: "DEFAULT", maybe: false, readyTabs: ["ACTING", "MODELING"] },
    ]);
  });

  it("reads BEST_FIT, RECENT and includeMaybe into the order", async () => {
    const { svc, repo } = make();
    repo.searchPage.mockResolvedValue([]);
    await svc.search("u1", query({ sort: "BEST_FIT" }));
    await svc.search("u1", query({ sort: "BEST_FIT", category: "ACTOR" }));
    await svc.search("u1", query({ sort: "RECENT", category: "ACTOR" }));
    await svc.search("u1", query({ includeMaybe: "true" }));
    expect(repo.searchPage.mock.calls.map((call) => call[1])).toEqual([
      { sort: "BEST_FIT", maybe: false, readyTabs: "ANY" },
      { sort: "BEST_FIT", maybe: false, readyTabs: ["ACTING"] },
      { sort: "RECENT", maybe: false, readyTabs: null },
      { sort: "DEFAULT", maybe: true, readyTabs: null },
    ]);
  });

  it("returns limit rows and a cursor that resumes after the last one", async () => {
    const { svc, repo } = make();
    const at = (m: number) => new Date(NOW.getTime() - m * 60_000);
    repo.searchPage.mockResolvedValueOnce([
      hit(row(ID.a, ["ACTING"], 1), [0, at(1), ID.a]),
      hit(row(ID.b, [], 2), [1, at(2), ID.b]),
      hit(row(ID.c, [], 3), [1, at(3), ID.c]),
    ]);
    const page = await svc.search("u1", query({ category: "ACTOR" }));
    expect(page.items.map((i) => i.id)).toEqual([ID.a, ID.b]);
    expect(page.items.map((i) => i.tabReady)).toEqual([
      { ACTING: true },
      { ACTING: false },
    ]);
    expect(payload(page.nextCursor)).toEqual({
      id: ID.b,
      o: "D.0.ACTING",
      k: [1, at(2).toISOString(), ID.b],
    });

    repo.searchPage.mockResolvedValueOnce([]);
    await svc.search(
      "u1",
      query({ category: "ACTOR", cursor: page.nextCursor }),
    );
    expect(repo.searchPage.mock.calls[1][2]).toEqual([1, at(2), ID.b]);
  });

  it("has no next cursor on the last page", async () => {
    const { svc, repo } = make();
    repo.searchPage.mockResolvedValue([
      hit(row(ID.a, [], 1), [new Date(NOW.getTime() - 60_000), ID.a]),
    ]);
    const page = await svc.search("u1", query({}));
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });

  it("answers 400 to a cursor of another order, before any read", async () => {
    const { svc, repo } = make();
    repo.searchPage.mockResolvedValueOnce([
      hit(row(ID.a, [], 1), [new Date(NOW.getTime() - 60_000), ID.a]),
      hit(row(ID.b, [], 2), [new Date(NOW.getTime() - 120_000), ID.b]),
      hit(row(ID.c, [], 3), [new Date(NOW.getTime() - 180_000), ID.c]),
    ]);
    const { nextCursor } = await svc.search("u1", query({}));
    repo.searchPage.mockClear();
    for (const extra of [
      { sort: "RECENT" },
      { includeMaybe: "true" },
      { category: "ACTOR" },
    ]) {
      await expect(
        svc.search("u1", query({ ...extra, cursor: nextCursor })),
      ).rejects.toBeInstanceOf(ValidationError);
    }
    expect(repo.searchPage).not.toHaveBeenCalled();
  });

  it("resumes a pre-phase {id} cursor after that row's place", async () => {
    const { svc, repo } = make();
    const at = new Date(NOW.getTime() - 60_000);
    repo.searchPosition.mockResolvedValue([at, ID.a]);
    repo.searchPage.mockResolvedValue([]);
    await svc.search("u1", query({ cursor: encodeCursor({ id: ID.a }) }));
    expect(repo.searchPosition).toHaveBeenCalledWith(
      expect.objectContaining({ requestingProducerId: "p1" }),
      { sort: "DEFAULT", maybe: false, readyTabs: null },
      ID.a,
    );
    expect(repo.searchPage.mock.calls[0][2]).toEqual([at, ID.a]);
  });

  it("returns an empty last page for a pre-phase {id} cursor on a row that is gone", async () => {
    const { svc, repo } = make();
    repo.searchPosition.mockResolvedValue(null);
    const page = await svc.search(
      "u1",
      query({ cursor: encodeCursor({ id: ID.a }) }),
    );
    expect(page).toEqual({ items: [], nextCursor: null });
    expect(repo.searchPage).not.toHaveBeenCalled();
  });

  it("resumes a B4 ready-first cursor where it left off", async () => {
    const { svc, repo } = make();
    repo.searchPage.mockResolvedValue([]);
    const at = new Date(NOW.getTime() - 60_000);
    const cursor = encodeCursor({
      id: ID.a,
      sortValue: at.toISOString(),
      readyTab: "ACTING",
      ready: false,
    } as never);
    await svc.search("u1", query({ category: "ACTOR", cursor }));
    expect(repo.searchPage.mock.calls[0][2]).toEqual([1, at, ID.a]);
  });

  it("answers 400 to a pre-B4 cursor under a tab category", async () => {
    const { svc, repo } = make();
    await expect(
      svc.search(
        "u1",
        query({ category: "ACTOR", cursor: encodeCursor({ id: ID.a }) }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(repo.searchPage).not.toHaveBeenCalled();
    expect(repo.searchPosition).not.toHaveBeenCalled();
  });

  it("names what a maybe row left blank, and nothing on an exact row", async () => {
    const { svc, repo } = make();
    const t = new Date(NOW.getTime() - 60_000);
    repo.searchPage.mockResolvedValue([
      hit({ ...row(ID.a, [], 1), heightCm: 170, build: "SLIM" }, [0, t, ID.a]),
      hit(row(ID.b, [], 1), [1, t, ID.b], false),
      hit(
        {
          ...row(ID.c, [], 1),
          heightCm: 175,
          availabilityStatus: "LIMITED",
        },
        [1, t, ID.c],
        false,
      ),
    ]);
    const page = await svc.search(
      "u1",
      TalentSearchQuery.parse({
        limit: 5,
        includeMaybe: "true",
        heightMin: "160",
        build: "SLIM",
        freeFrom: "2026-12-25",
      }),
    );
    expect(page.items.map((i) => i.missing)).toEqual([
      undefined,
      ["HEIGHT", "BUILD"],
      ["BUILD", "FREE_FROM"],
    ]);
  });
});

describe("TalentService.count", () => {
  it("counts behind the search gate", async () => {
    const { svc, repo, producers } = make();
    producers.findByUserId.mockResolvedValueOnce({
      id: "p1",
      userId: "u1",
      canSearchTalent: false,
    });
    await expect(
      svc.count("u1", TalentCountQuery.parse({})),
    ).rejects.toBeInstanceOf(ProducerNotApprovedForSearchError);
    expect(repo.countMatches).not.toHaveBeenCalled();
  });

  it("returns the two counts without suggestions when anyone is found", async () => {
    const { svc, repo } = make();
    repo.countMatches.mockResolvedValue({ exact: 0, maybe: 4 });
    const result = await svc.count(
      "u1",
      TalentCountQuery.parse({ suggest: "true", heightMin: "180" }),
    );
    expect(result).toEqual({ exact: 0, maybe: 4 });
    expect(repo.countWithout).not.toHaveBeenCalled();
  });

  it("returns no suggestions unless asked", async () => {
    const { svc, repo } = make();
    repo.countMatches.mockResolvedValue({ exact: 0, maybe: 0 });
    const result = await svc.count(
      "u1",
      TalentCountQuery.parse({ governorate: "Aswan" }),
    );
    expect(result).toEqual({ exact: 0, maybe: 0 });
    expect(repo.countWithout).not.toHaveBeenCalled();
  });

  it("suggests up to three filters to drop, biggest first, never a 0", async () => {
    const { svc, repo } = make();
    repo.countMatches.mockResolvedValue({ exact: 0, maybe: 0 });
    // One count per droppable filter, in TalentCountFilter order:
    // governorate, gender, skills ×2, languages, hasReel.
    repo.countWithout.mockResolvedValue([3, 0, 7, 3, 12, 1]);
    const result = await svc.count(
      "u1",
      TalentCountQuery.parse({
        suggest: "true",
        governorate: "Aswan",
        gender: "FEMALE",
        skills: ["Fencing", "Juggling"],
        languages: "Italian",
        hasReel: "true",
      }),
    );
    const drops = repo.countWithout.mock.calls[0][1];
    expect(drops).toEqual([
      { filter: "governorate", value: undefined },
      { filter: "gender", value: undefined },
      { filter: "skills", value: "Fencing" },
      { filter: "skills", value: "Juggling" },
      { filter: "languages", value: "Italian" },
      { filter: "hasReel", value: undefined },
    ]);
    expect(result).toEqual({
      exact: 0,
      maybe: 0,
      without: [
        { filter: "languages", value: "Italian", count: 12 },
        { filter: "skills", value: "Fencing", count: 7 },
        // A tie keeps the list's order: governorate before Juggling.
        { filter: "governorate", value: undefined, count: 3 },
      ],
    });
    expect(TalentCountResult.parse(result)).toBeTruthy();
  });
});
