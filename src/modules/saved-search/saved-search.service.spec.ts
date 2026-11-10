import type { SavedSearch } from "@prisma/client";

import {
  CreateSavedSearchInput,
  SAVED_SEARCHES_MAX_PER_TALENT,
  UpdateSavedSearchInput,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";

import { SavedSearchLimitError } from "./saved-search.errors";
import { SavedSearchService } from "./saved-search.service";

// =============================================================================
// SavedSearchService — the talent's own rows:
//   - create: default DAILY, filters validated by the feed's schema, 409 cap
//   - update: name/frequency only; OFF → on restarts the window now
//   - not yours / missing → 404 everywhere; seen clears the badge
// =============================================================================

function makeRow(overrides: Partial<SavedSearch> = {}): SavedSearch {
  return {
    id: "s1",
    talentId: "t1",
    name: "Actor · Cairo",
    filters: { category: "ACTOR", governorate: "Cairo" },
    frequency: "DAILY",
    lastAlertedAt: null,
    newMatchCount: 2,
    createdAt: new Date("2026-11-10T08:00:00.000Z"),
    updatedAt: new Date("2026-11-10T08:00:00.000Z"),
    ...overrides,
  };
}

function setup(talent: { id: string } | null = { id: "t1" }) {
  const repo = {
    listForTalent: jest.fn().mockResolvedValue([makeRow()]),
    findOwned: jest.fn().mockResolvedValue(makeRow()),
    createCapped: jest.fn().mockResolvedValue(makeRow()),
    updateOwned: jest.fn().mockResolvedValue(makeRow()),
    deleteOwned: jest.fn().mockResolvedValue(true),
  };
  const talents = { findByUserId: jest.fn().mockResolvedValue(talent) };
  const service = new SavedSearchService(repo as never, talents as never);
  return { service, repo, talents };
}

describe("SavedSearch DTOs", () => {
  it("defaults the frequency to DAILY (T-05 AC)", () => {
    const parsed = CreateSavedSearchInput.parse({
      name: "  Actor · Cairo ",
      filters: { category: "ACTOR" },
    });
    expect(parsed.frequency).toBe("DAILY");
    expect(parsed.name).toBe("Actor · Cairo");
  });

  it("accepts only the feed's facets, validated by the feed's schema", () => {
    expect(
      CreateSavedSearchInput.safeParse({
        name: "x",
        filters: { governorate: "Atlantis" },
      }).success,
    ).toBe(false);
    expect(
      CreateSavedSearchInput.safeParse({
        name: "x",
        filters: { sort: "NEWEST" },
      }).success,
    ).toBe(false);
    expect(
      CreateSavedSearchInput.safeParse({ name: "x", filters: { evil: 1 } })
        .success,
    ).toBe(false);
    expect(
      CreateSavedSearchInput.safeParse({ name: "", filters: {} }).success,
    ).toBe(false);
  });

  it("refuses filters on update (immutable) and an empty patch", () => {
    expect(
      UpdateSavedSearchInput.safeParse({ filters: { category: "ACTOR" } })
        .success,
    ).toBe(false);
    expect(UpdateSavedSearchInput.safeParse({}).success).toBe(false);
    expect(UpdateSavedSearchInput.safeParse({ frequency: "OFF" }).success).toBe(
      true,
    );
  });
});

describe("SavedSearchService", () => {
  it("lists the caller's searches as views", async () => {
    const { service, repo } = setup();

    const result = await service.list("u1");

    expect(repo.listForTalent).toHaveBeenCalledWith("t1");
    expect(result.items[0]).toMatchObject({
      id: "s1",
      filters: { category: "ACTOR", governorate: "Cairo" },
      frequency: "DAILY",
      newMatchCount: 2,
      lastAlertedAt: null,
    });
  });

  it("404s a caller with no talent profile", async () => {
    const { service } = setup(null);
    await expect(service.list("u1")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("creates under the cap", async () => {
    const { service, repo } = setup();

    await service.create("u1", {
      name: "Actor · Cairo",
      filters: { category: "ACTOR" },
      frequency: "DAILY",
    });

    expect(repo.createCapped).toHaveBeenCalledWith(
      "t1",
      {
        name: "Actor · Cairo",
        filters: { category: "ACTOR" },
        frequency: "DAILY",
      },
      SAVED_SEARCHES_MAX_PER_TALENT,
    );
  });

  it("answers 409 SAVED_SEARCH_LIMIT at the cap", async () => {
    const { service, repo } = setup();
    repo.createCapped.mockResolvedValue(null);

    const err = await service
      .create("u1", { name: "x", filters: {}, frequency: "DAILY" })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(SavedSearchLimitError);
    expect((err as SavedSearchLimitError).status).toBe(409);
    expect((err as SavedSearchLimitError).code).toBe("SAVED_SEARCH_LIMIT");
  });

  it("restarts the alert window when alerts are turned back on", async () => {
    const { service, repo } = setup();
    repo.findOwned.mockResolvedValue(makeRow({ frequency: "OFF" }));

    await service.update("u1", "s1", { frequency: "INSTANT" });

    const data = repo.updateOwned.mock.calls[0][2];
    expect(data.frequency).toBe("INSTANT");
    expect(data.lastAlertedAt).toBeInstanceOf(Date);
  });

  it("keeps the cursor on a rename or a switch between on-frequencies", async () => {
    const { service, repo } = setup();

    await service.update("u1", "s1", { name: "New", frequency: "INSTANT" });

    expect(repo.updateOwned).toHaveBeenCalledWith("s1", "t1", {
      name: "New",
      frequency: "INSTANT",
    });
  });

  it("404s an update, delete or seen on a search that is not the caller's", async () => {
    const { service, repo } = setup();
    repo.findOwned.mockResolvedValue(null);
    repo.updateOwned.mockResolvedValue(null);
    repo.deleteOwned.mockResolvedValue(false);

    await expect(
      service.update("u1", "other", { name: "x" }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.remove("u1", "other")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(service.markSeen("u1", "other")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("clears newMatchCount when the talent opens the search", async () => {
    const { service, repo } = setup();
    repo.updateOwned.mockResolvedValue(makeRow({ newMatchCount: 0 }));

    const view = await service.markSeen("u1", "s1");

    expect(repo.updateOwned).toHaveBeenCalledWith("s1", "t1", {
      newMatchCount: 0,
    });
    expect(view.newMatchCount).toBe(0);
  });

  it("reads unparseable stored filters as no filters", async () => {
    const { service, repo } = setup();
    repo.listForTalent.mockResolvedValue([
      makeRow({ filters: { category: "ASTRONAUT" } }),
    ]);

    const result = await service.list("u1");

    expect(result.items[0].filters).toEqual({});
  });
});
