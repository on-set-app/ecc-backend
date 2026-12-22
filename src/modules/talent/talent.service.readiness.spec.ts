import type { EventEmitter2 } from "@nestjs/event-emitter";

import {
  CreateTalentProfileInput,
  TalentSearchQuery,
  UpdateTalentProfileInput,
} from "@shared";

import { ValidationError } from "../../common/errors/app-error";
import { encodeCursor } from "../../common/pagination/cursor";
import type { ProducerRepository } from "../producer/producer.repository";
import type { SkillPickValidator } from "../skill-taxonomy/skill-picks";
import { GuardianMinors } from "../guardian/guardian-minors";

import { TalentService } from "./talent.service";
import { ProjectTypeTaxonomyService } from "../project-type-taxonomy/project-type-taxonomy.service";
import type { TalentRepository } from "./talent.repository";

// =============================================================================
// Talent profile phase (B4) — the service side of readiness: which writes
// stamp sectionsSavedAt, the owner view's credit count, and the ready-first
// producer search (two group reads, one page).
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
    search: jest.fn(),
    // B4: a page that can span both groups reads on one snapshot; here it
    // hands the same search mock to the reads.
    searchSnapshot: jest.fn(),
    countReadinessCredits: jest.fn().mockResolvedValue(2),
  };
  const producers = {
    findByUserId: jest
      .fn()
      .mockResolvedValue({ id: "p1", userId: "u1", canSearchTalent: true }),
  };
  repo.searchSnapshot.mockImplementation(
    (read: (search: typeof repo.search) => Promise<unknown>) =>
      read(repo.search),
  );
  const svc = new TalentService(
    repo as unknown as TalentRepository,
    producers as unknown as ProducerRepository,
    { emitAsync: jest.fn() } as unknown as EventEmitter2,
    { resolve: jest.fn() } as unknown as SkillPickValidator,
    GuardianMinors.fixed(false),
    { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
  );
  return { svc, repo };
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

describe("TalentService.search — ready first (B4)", () => {
  /** cuid-shaped ids: a cursor's id must look like one. */
  const cid = (name: string) => name.padEnd(24, "0");
  const ID = {
    r1: cid("r1"),
    r2: cid("r2"),
    r3: cid("r3"),
    n1: cid("n1"),
    n2: cid("n2"),
  };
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
    heightCm: null,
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

  const query = (extra: Record<string, unknown>) =>
    TalentSearchQuery.parse({ limit: 2, ...extra });

  it("keeps the usual single read and {id} cursor without a category", async () => {
    const { svc, repo } = make();
    repo.search.mockResolvedValue([
      row("a", [], 1),
      row("b", [], 2),
      row("c", [], 3),
    ]);
    const page = await svc.search("u1", query({}));
    expect(repo.search).toHaveBeenCalledTimes(1);
    expect(repo.search.mock.calls[0][0]).not.toHaveProperty("readiness");
    expect(page.nextCursor).toBe(encodeCursor({ id: "b" }));
    expect(page.items.map((i) => i.tabReady)).toEqual([
      { ACTING: false },
      { ACTING: false },
    ]);
  });

  it("keeps the usual order for a category that opens no tab", async () => {
    const { svc, repo } = make();
    repo.search.mockResolvedValue([]);
    await svc.search("u1", query({ category: "CONTENT_CREATOR" }));
    expect(repo.search).toHaveBeenCalledTimes(1);
    expect(repo.search.mock.calls[0][0]).not.toHaveProperty("readiness");
  });

  it("reads the ready group, then fills the page from the not-ready group", async () => {
    const { svc, repo } = make();
    repo.search
      .mockResolvedValueOnce([row(ID.r1, ["ACTING"], 5)])
      .mockResolvedValueOnce([row(ID.n1, [], 1), row(ID.n2, [], 2)]);
    const page = await svc.search("u1", query({ category: "ACTOR" }));
    expect(repo.search.mock.calls[0][0]).toMatchObject({
      limit: 2,
      cursorId: undefined,
      readiness: { tab: "ACTING", ready: true, after: undefined },
    });
    expect(repo.search.mock.calls[1][0]).toMatchObject({
      limit: 1,
      readiness: { tab: "ACTING", ready: false },
    });
    expect(page.items.map((i) => i.id)).toEqual([ID.r1, ID.n1]);
    expect(page.items.map((i) => i.tabReady)).toEqual([
      { ACTING: true },
      { ACTING: false },
    ]);
    const next = JSON.parse(
      Buffer.from(page.nextCursor ?? "", "base64url").toString("utf8"),
    );
    expect(next).toEqual({
      id: ID.n1,
      sortValue: new Date(NOW.getTime() - 60_000).toISOString(),
      readyTab: "ACTING",
      ready: false,
    });
  });

  it("reads both groups on one snapshot when the page starts in the ready group", async () => {
    const { svc, repo } = make();
    repo.search
      .mockResolvedValueOnce([row(ID.r1, ["ACTING"], 5)])
      .mockResolvedValueOnce([row(ID.n1, [], 1), row(ID.n2, [], 2)]);
    await svc.search("u1", query({ category: "ACTOR" }));
    expect(repo.searchSnapshot).toHaveBeenCalledTimes(1);
    expect(repo.search).toHaveBeenCalledTimes(2);
  });

  it("makes one plain read, no snapshot, for a page that starts in the not-ready group", async () => {
    const { svc, repo } = make();
    repo.search.mockResolvedValueOnce([row(ID.n1, [], 1), row(ID.n2, [], 2)]);
    const cursor = encodeCursor({
      id: ID.r1,
      sortValue: new Date(NOW.getTime() - 5 * 60_000).toISOString(),
      readyTab: "ACTING",
      ready: false,
    } as never);
    const page = await svc.search("u1", query({ category: "ACTOR", cursor }));
    expect(repo.searchSnapshot).not.toHaveBeenCalled();
    expect(repo.search).toHaveBeenCalledTimes(1);
    expect(repo.search.mock.calls[0][0]).toMatchObject({
      readiness: { tab: "ACTING", ready: false },
    });
    expect(page.items.map((i) => i.id)).toEqual([ID.n1, ID.n2]);
  });

  it("does not read the not-ready group while the ready group fills the page", async () => {
    const { svc, repo } = make();
    repo.search.mockResolvedValueOnce([
      row(ID.r1, ["ACTING"], 1),
      row(ID.r2, ["ACTING"], 2),
      row(ID.r3, ["ACTING"], 3),
    ]);
    const page = await svc.search("u1", query({ category: "ACTOR" }));
    expect(repo.search).toHaveBeenCalledTimes(1);
    expect(page.items.map((i) => i.id)).toEqual([ID.r1, ID.r2]);
  });

  it("resumes inside the not-ready group from its cursor", async () => {
    const { svc, repo } = make();
    repo.search.mockResolvedValueOnce([row(ID.n2, [], 2)]);
    const at = new Date(NOW.getTime() - 60_000);
    const cursor = encodeCursor({
      id: ID.n1,
      sortValue: at.toISOString(),
      readyTab: "ACTING",
      ready: false,
    } as never);
    const page = await svc.search("u1", query({ category: "ACTOR", cursor }));
    expect(repo.search).toHaveBeenCalledTimes(1);
    expect(repo.search.mock.calls[0][0]).toMatchObject({
      cursorId: undefined,
      readiness: {
        tab: "ACTING",
        ready: false,
        after: { lastActiveAt: at, id: ID.n1 },
      },
    });
    expect(page.nextCursor).toBeNull();
  });

  it("answers 400 to a pre-B4 cursor under a tab category", async () => {
    const { svc, repo } = make();
    await expect(
      svc.search(
        "u1",
        query({ category: "ACTOR", cursor: encodeCursor({ id: ID.n1 }) }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(repo.search).not.toHaveBeenCalled();
  });
});
