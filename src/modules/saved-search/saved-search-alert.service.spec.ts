// expo-server-sdk is ESM-only; the sender is mocked anyway.
jest.mock("expo-server-sdk", () => ({ Expo: class {} }));

import {
  cursorOf,
  isEligibleRecipient,
  SavedSearchAlertService,
} from "./saved-search-alert.service";
import {
  SAVED_SEARCH_CUTOFF_LAG_MS,
  SAVED_SEARCH_MIN_ALERT_GAP_MS,
  SAVED_SEARCH_SWEEP_BATCH_SIZE,
  SAVED_SEARCH_SWEEP_MAX_BATCHES,
} from "./saved-search.constants";
import type { DueSavedSearch } from "./saved-search.repository";

// =============================================================================
// SavedSearchAlertService — the T-05 sweep, with the repository, discovery and
// sender mocked:
//   - due selection (cutoff lag + per-frequency gap), nothing due → no work
//   - early exit: no role went live → every due cursor advanced, no counts
//   - cursor: max(lastAlertedAt, createdAt) → cutoff, matched or not
//   - one notification per search, never one per role; none for 0 matches
//   - a lost claim (retry / concurrent run) never notifies
//   - ineligible owners and unreadable filters are advanced, not counted
// =============================================================================

const NOW = new Date("2026-11-10T07:00:00.000Z");
const CUTOFF = new Date(NOW.getTime() - SAVED_SEARCH_CUTOFF_LAG_MS);

function makeSearch(overrides: Partial<DueSavedSearch> = {}): DueSavedSearch {
  return {
    id: "s1",
    name: "Actor · Cairo",
    filters: { category: "ACTOR", governorate: "Cairo" },
    lastAlertedAt: new Date("2026-11-09T06:59:00.000Z"),
    createdAt: new Date("2026-11-01T10:00:00.000Z"),
    talent: {
      userId: "u1",
      isMinor: false,
      dob: new Date("1995-06-15T00:00:00.000Z"),
      blockedProducers: ["blocked-producer"],
      deletedAt: null,
      user: { deletedAt: null, suspendedAt: null },
    },
    ...overrides,
  };
}

function setup(opts: {
  oldest?: Date | null;
  anyLive?: boolean;
  batches?: DueSavedSearch[][];
  matches?: number;
  claim?: boolean | ((id: string) => boolean);
}) {
  const batches = [...(opts.batches ?? [])];
  const repo = {
    oldestDueCursor: jest
      .fn()
      .mockResolvedValue(opts.oldest === undefined ? CUTOFF : opts.oldest),
    advanceAllDue: jest.fn().mockResolvedValue(7),
    findDue: jest.fn().mockImplementation(async () => batches.shift() ?? []),
    claimWindow: jest
      .fn()
      .mockImplementation(async (id: string) =>
        typeof opts.claim === "function"
          ? opts.claim(id)
          : (opts.claim ?? true),
      ),
  };
  const discovery = {
    anyRoleWentLive: jest.fn().mockResolvedValue(opts.anyLive ?? true),
    countNewRolesForSearch: jest.fn().mockResolvedValue(opts.matches ?? 0),
  };
  const sender = { send: jest.fn().mockResolvedValue(undefined) };
  const service = new SavedSearchAlertService(
    repo as never,
    discovery as never,
    sender as never,
  );
  return { service, repo, discovery, sender };
}

describe("SavedSearchAlertService.sweep", () => {
  it("selects due searches with the cutoff lag and the frequency's gap", async () => {
    const { service, repo } = setup({ oldest: null });

    await service.sweep("DAILY", NOW);

    const dueBefore = new Date(
      CUTOFF.getTime() - SAVED_SEARCH_MIN_ALERT_GAP_MS.DAILY,
    );
    expect(repo.oldestDueCursor).toHaveBeenCalledWith("DAILY", dueBefore);
  });

  it("uses the instant gap for instant sweeps", async () => {
    const { service, repo } = setup({ oldest: null });

    await service.sweep("INSTANT", NOW);

    const dueBefore = new Date(
      CUTOFF.getTime() - SAVED_SEARCH_MIN_ALERT_GAP_MS.INSTANT,
    );
    expect(repo.oldestDueCursor).toHaveBeenCalledWith("INSTANT", dueBefore);
  });

  it("does nothing when no search is due", async () => {
    const { service, repo, discovery, sender } = setup({ oldest: null });

    const result = await service.sweep("DAILY", NOW);

    expect(result).toEqual({ swept: 0, notified: 0, capped: false });
    expect(discovery.anyRoleWentLive).not.toHaveBeenCalled();
    expect(repo.findDue).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("exits early when no role went live since the oldest cursor, advancing every due cursor", async () => {
    const oldest = new Date("2026-11-08T07:00:00.000Z");
    const { service, repo, discovery, sender } = setup({
      oldest,
      anyLive: false,
    });

    const result = await service.sweep("DAILY", NOW);

    expect(discovery.anyRoleWentLive).toHaveBeenCalledWith({
      after: oldest,
      until: CUTOFF,
    });
    expect(repo.advanceAllDue).toHaveBeenCalledWith(
      "DAILY",
      expect.any(Date),
      CUTOFF,
    );
    expect(repo.findDue).not.toHaveBeenCalled();
    expect(discovery.countNewRolesForSearch).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
    expect(result).toEqual({ swept: 7, notified: 0, capped: false });
  });

  it("counts through the discovery query as that talent, from the cursor to the cutoff", async () => {
    const search = makeSearch();
    const { service, discovery } = setup({ batches: [[search]], matches: 3 });

    await service.sweep("DAILY", NOW);

    expect(discovery.countNewRolesForSearch).toHaveBeenCalledWith(
      { category: "ACTOR", governorate: "Cairo" },
      { blockedProducerIds: ["blocked-producer"] },
      { after: search.lastAlertedAt, until: CUTOFF },
    );
  });

  it("sends one notification per search for all its new roles, with the matches in the claim", async () => {
    const search = makeSearch();
    const { service, repo, sender } = setup({
      batches: [[search]],
      matches: 3,
    });

    const result = await service.sweep("DAILY", NOW);

    expect(repo.claimWindow).toHaveBeenCalledWith(
      "s1",
      "DAILY",
      search.lastAlertedAt,
      CUTOFF,
      3,
    );
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send).toHaveBeenCalledWith({
      type: "SAVED_SEARCH_MATCH",
      recipientUserId: "u1",
      tokens: { count: "3", search: "Actor · Cairo" },
      subjectType: "saved_search",
      subjectId: "s1",
      actionRoute: "/saved?seg=searches&search=s1",
    });
    expect(result).toEqual({ swept: 1, notified: 1, capped: false });
  });

  it("claims the cursor before notifying", async () => {
    const order: string[] = [];
    const { service, repo, sender } = setup({
      batches: [[makeSearch()]],
      matches: 1,
    });
    repo.claimWindow.mockImplementation(async () => {
      order.push("claim");
      return true;
    });
    sender.send.mockImplementation(async () => {
      order.push("send");
    });

    await service.sweep("INSTANT", NOW);

    expect(order).toEqual(["claim", "send"]);
  });

  it("advances the cursor without notifying when nothing matched", async () => {
    const { service, repo, sender } = setup({
      batches: [[makeSearch()]],
      matches: 0,
    });

    const result = await service.sweep("DAILY", NOW);

    expect(repo.claimWindow).toHaveBeenCalledWith(
      "s1",
      "DAILY",
      expect.any(Date),
      CUTOFF,
      0,
    );
    expect(sender.send).not.toHaveBeenCalled();
    expect(result).toEqual({ swept: 1, notified: 0, capped: false });
  });

  it("isolates a search whose count throws: logs, advances it, and carries on", async () => {
    const { service, repo, discovery, sender } = setup({
      batches: [[makeSearch({ id: "bad" }), makeSearch({ id: "good" })]],
    });
    discovery.countNewRolesForSearch
      .mockRejectedValueOnce(new Error("statement timeout"))
      .mockResolvedValueOnce(2);

    const result = await service.sweep("DAILY", NOW);

    expect(repo.claimWindow).toHaveBeenCalledWith(
      "bad",
      "DAILY",
      expect.any(Date),
      CUTOFF,
      0,
    );
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send).toHaveBeenCalledWith(
      expect.objectContaining({ subjectId: "good" }),
    );
    expect(result).toEqual({ swept: 2, notified: 1, capped: false });
  });

  it("fails the run when even the advance fails (the database is down)", async () => {
    const { service, repo, discovery } = setup({ batches: [[makeSearch()]] });
    discovery.countNewRolesForSearch.mockRejectedValue(
      new Error("connection refused"),
    );
    repo.claimWindow.mockRejectedValue(new Error("connection refused"));

    await expect(service.sweep("DAILY", NOW)).rejects.toThrow(
      "connection refused",
    );
  });

  it("never notifies for a window another run already claimed (retry safety)", async () => {
    const { service, sender } = setup({
      batches: [[makeSearch()]],
      matches: 4,
      claim: false,
    });

    const result = await service.sweep("DAILY", NOW);

    expect(sender.send).not.toHaveBeenCalled();
    expect(result).toEqual({ swept: 0, notified: 0, capped: false });
  });

  it("uses createdAt as the cursor for a search never swept", async () => {
    const search = makeSearch({ lastAlertedAt: null });
    const { service, discovery, repo } = setup({
      batches: [[search]],
      matches: 1,
    });

    await service.sweep("INSTANT", NOW);

    expect(discovery.countNewRolesForSearch).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      { after: search.createdAt, until: CUTOFF },
    );
    // The compare-and-set is on what was read: null.
    expect(repo.claimWindow).toHaveBeenCalledWith(
      "s1",
      "INSTANT",
      null,
      CUTOFF,
      1,
    );
  });

  it("advances an ineligible owner's search without counting or notifying", async () => {
    const minor = makeSearch({
      id: "minor",
      talent: { ...makeSearch().talent, isMinor: true },
    });
    const suspended = makeSearch({
      id: "suspended",
      talent: {
        ...makeSearch().talent,
        user: { deletedAt: null, suspendedAt: new Date() },
      },
    });
    const { service, discovery, repo, sender } = setup({
      batches: [[minor, suspended]],
      matches: 5,
    });

    await service.sweep("DAILY", NOW);

    expect(discovery.countNewRolesForSearch).not.toHaveBeenCalled();
    expect(repo.claimWindow).toHaveBeenCalledTimes(2);
    expect(repo.claimWindow.mock.calls.map((c) => c[4])).toEqual([0, 0]);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("skips filters that no longer parse but still advances the search", async () => {
    const { service, discovery, repo, sender } = setup({
      batches: [[makeSearch({ filters: { category: "ASTRONAUT" } })]],
      matches: 2,
    });

    await service.sweep("DAILY", NOW);

    expect(discovery.countNewRolesForSearch).not.toHaveBeenCalled();
    expect(repo.claimWindow).toHaveBeenCalledWith(
      "s1",
      "DAILY",
      expect.any(Date),
      CUTOFF,
      0,
    );
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("reads batches until a short one, and reports a hit cap", async () => {
    const full = Array.from({ length: SAVED_SEARCH_SWEEP_BATCH_SIZE }, (_, i) =>
      makeSearch({ id: `s${i}` }),
    );
    const many = Array.from(
      { length: SAVED_SEARCH_SWEEP_MAX_BATCHES },
      () => full,
    );
    const { service, repo } = setup({ batches: many, matches: 0 });

    const result = await service.sweep("INSTANT", NOW);

    expect(repo.findDue).toHaveBeenCalledTimes(SAVED_SEARCH_SWEEP_MAX_BATCHES);
    expect(result.capped).toBe(true);

    const short = setup({ batches: [full, [makeSearch()]], matches: 0 });
    const shortResult = await short.service.sweep("INSTANT", NOW);
    expect(short.repo.findDue).toHaveBeenCalledTimes(2);
    expect(shortResult).toEqual({
      swept: SAVED_SEARCH_SWEEP_BATCH_SIZE + 1,
      notified: 0,
      capped: false,
    });
  });

  it("only ever sweeps the frequency it was asked for (OFF has no sweep)", async () => {
    const { service, repo } = setup({ batches: [[makeSearch()]], matches: 0 });

    await service.sweep("INSTANT", NOW);

    expect(repo.oldestDueCursor.mock.calls[0][0]).toBe("INSTANT");
    expect(repo.findDue.mock.calls.every((c) => c[0] === "INSTANT")).toBe(true);
    expect(repo.claimWindow.mock.calls.every((c) => c[1] === "INSTANT")).toBe(
      true,
    );
  });
});

describe("cursorOf", () => {
  it("is the later of lastAlertedAt and createdAt", () => {
    const createdAt = new Date("2026-11-05T00:00:00Z");
    expect(cursorOf({ lastAlertedAt: null, createdAt })).toBe(createdAt);
    const later = new Date("2026-11-06T00:00:00Z");
    expect(cursorOf({ lastAlertedAt: later, createdAt })).toBe(later);
    const earlier = new Date("2026-11-04T00:00:00Z");
    expect(cursorOf({ lastAlertedAt: earlier, createdAt })).toBe(createdAt);
  });
});

describe("isEligibleRecipient", () => {
  const base = makeSearch().talent;

  it("accepts a live adult", () => {
    expect(isEligibleRecipient(base, NOW)).toBe(true);
  });

  it("refuses deleted, suspended and minor accounts", () => {
    expect(isEligibleRecipient({ ...base, deletedAt: NOW }, NOW)).toBe(false);
    expect(
      isEligibleRecipient(
        { ...base, user: { deletedAt: NOW, suspendedAt: null } },
        NOW,
      ),
    ).toBe(false);
    expect(
      isEligibleRecipient(
        { ...base, user: { deletedAt: null, suspendedAt: NOW } },
        NOW,
      ),
    ).toBe(false);
    expect(isEligibleRecipient({ ...base, isMinor: true }, NOW)).toBe(false);
    expect(
      isEligibleRecipient(
        { ...base, dob: new Date("2012-01-01T00:00:00Z") },
        NOW,
      ),
    ).toBe(false);
  });
});
