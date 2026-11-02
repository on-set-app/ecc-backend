import { NotFoundError } from "../../common/errors/app-error";
import type { ConflictService } from "../availability/conflict.service";

import type { HubRepository } from "./hub.repository";
import { HubService } from "./hub.service";

// =============================================================================
// The hub aggregate.
//
// Two things are worth pinning here beyond the mapping: that the whole screen
// is ONE batch of queries (it fires on every app open, and a waterfall would
// show as a home screen painting in stages), and that the invitation cards
// share a single pre-loaded schedule rather than doing a conflict lookup per
// card.
// =============================================================================

// 2026-09-10 09:00Z → 2026-09-10 in Cairo, September.
const NOW = new Date("2026-09-10T09:00:00Z");

function makeRepo() {
  return {
    findUpcomingShoots: jest.fn().mockResolvedValue([]),
    findNextDeadline: jest.fn().mockResolvedValue(null),
    listPendingInvitations: jest.fn().mockResolvedValue([]),
    countPendingApplications: jest.fn().mockResolvedValue(0),
    countSavedDrafts: jest.fn().mockResolvedValue(0),
    countTapesRequested: jest.fn().mockResolvedValue(0),
    countCompletedSince: jest.fn().mockResolvedValue(0),
  };
}

function makeConflicts() {
  return {
    loadSchedule: jest.fn().mockResolvedValue({ commitments: [] }),
    check: jest.fn().mockReturnValue({ status: "NONE", items: [] }),
  };
}

function makeService(
  repo = makeRepo(),
  conflicts = makeConflicts(),
  profile: { id: string } | null = { id: "t1" },
) {
  const talents = { findByUserId: jest.fn().mockResolvedValue(profile) };
  const service = new HubService(
    repo as unknown as HubRepository,
    talents as never,
    conflicts as unknown as ConflictService,
  );
  return { service, repo, conflicts, talents };
}

const shootRow = {
  id: "bk1",
  role: {
    id: "r1",
    title: "Lead",
    project: {
      id: "p1",
      title: "Cairo Nights",
      city: "Cairo",
      governorate: "Cairo",
      addressLine: "12 Zamalek St",
      shootStart: new Date("2026-09-20T08:00:00Z"),
      shootEnd: new Date("2026-09-22T20:00:00Z"),
      producer: { companyName: "Mizan Studios" },
    },
  },
};

function invitationRow(id: string, projectId: string) {
  return {
    id,
    createdAt: new Date("2026-09-09T10:00:00Z"),
    role: {
      id: `r-${id}`,
      title: "Extra",
      project: {
        id: projectId,
        title: "Other Shoot",
        shootStart: new Date("2026-09-21T08:00:00Z"),
        shootEnd: null,
      },
    },
    producer: { companyName: "Nile Films" },
  };
}

describe("HubService.load", () => {
  it("404s when the caller has no talent profile", async () => {
    const { service } = makeService(makeRepo(), makeConflicts(), null);
    await expect(service.load("u1", NOW)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("returns a designed-empty shape for a brand new talent", async () => {
    // R8: this screen replaces the home screen, so "no data" is a first-run
    // experience. Nulls and zeroes, never a throw or a missing key.
    const { service } = makeService();
    await expect(service.load("u1", NOW)).resolves.toEqual({
      nextShoot: null,
      nextDeadline: null,
      invitations: [],
      counters: {
        pendingApplications: 0,
        savedDrafts: 0,
        tapesRequested: 0,
        completedThisMonth: 0,
      },
    });
  });

  it("issues every read in one batch, with no waterfall", async () => {
    // Each repo call is asserted to have happened; the Promise.all in the
    // service is what makes them concurrent. A regression that awaited them
    // in sequence would still pass this, so the smoke asserts wall-clock —
    // this pins the query COUNT, which is the part that silently grows.
    const repo = makeRepo();
    const conflicts = makeConflicts();
    const { service } = makeService(repo, conflicts);

    await service.load("u1", NOW);

    expect(repo.findUpcomingShoots).toHaveBeenCalledTimes(1);
    expect(repo.findNextDeadline).toHaveBeenCalledTimes(1);
    expect(repo.listPendingInvitations).toHaveBeenCalledTimes(1);
    expect(repo.countPendingApplications).toHaveBeenCalledTimes(1);
    expect(repo.countSavedDrafts).toHaveBeenCalledTimes(1);
    expect(repo.countTapesRequested).toHaveBeenCalledTimes(1);
    expect(repo.countCompletedSince).toHaveBeenCalledTimes(1);
    expect(conflicts.loadSchedule).toHaveBeenCalledTimes(1);
  });

  it("counts completions from the start of the platform-time month", async () => {
    // Cairo is UTC+3 in September, so the month begins at 2026-08-31T21:00Z.
    // Using UTC midnight would count the last three hours of August as this
    // month's work.
    const repo = makeRepo();
    const { service } = makeService(repo);

    await service.load("u1", NOW);

    const since = repo.countCompletedSince.mock.calls[0][1] as Date;
    expect(since.toISOString()).toBe("2026-08-31T21:00:00.000Z");
  });

  it("maps the next shoot including its address", async () => {
    // Every row this query returns is an ACCEPTED booking held by the
    // requesting talent — the audience the reveal rule permits.
    const repo = makeRepo();
    repo.findUpcomingShoots.mockResolvedValue([shootRow]);
    const { service } = makeService(repo);

    const hub = await service.load("u1", NOW);

    expect(hub.nextShoot).toEqual({
      bookingId: "bk1",
      roleId: "r1",
      roleTitle: "Lead",
      projectId: "p1",
      projectTitle: "Cairo Nights",
      producerName: "Mizan Studios",
      city: "Cairo",
      governorate: "Cairo",
      addressLine: "12 Zamalek St",
      shootStart: "2026-09-20T08:00:00.000Z",
      shootEnd: "2026-09-22T20:00:00.000Z",
    });
  });

  it("degrades to no next shoot if the row somehow lacks a start date", async () => {
    const repo = makeRepo();
    repo.findUpcomingShoots.mockResolvedValue([
      {
        ...shootRow,
        role: {
          ...shootRow.role,
          project: { ...shootRow.role.project, shootStart: null },
        },
      },
    ]);
    const { service } = makeService(repo);

    expect((await service.load("u1", NOW)).nextShoot).toBeNull();
  });

  describe("which shoot is next (production round 1 review)", () => {
    function row(
      id: string,
      project: Partial<(typeof shootRow)["role"]["project"]> & {
        shootMode?: "RANGE" | "DAYS";
        shootDays?: string[];
      },
    ) {
      return {
        ...shootRow,
        id,
        role: {
          ...shootRow.role,
          project: {
            ...shootRow.role.project,
            shootMode: "RANGE" as const,
            shootDays: [] as string[],
            ...project,
          },
        },
      };
    }

    it("DAYS: reports the next listed day, not the (past) first day", async () => {
      const repo = makeRepo();
      repo.findUpcomingShoots.mockResolvedValue([
        row("bk-days", {
          shootMode: "DAYS",
          shootDays: ["2026-09-05", "2026-09-12", "2026-09-25"],
          shootStart: new Date("2026-09-05T00:00:00.000Z"),
          shootEnd: new Date("2026-09-25T00:00:00.000Z"),
        }),
      ]);
      const { service } = makeService(repo);

      const next = (await service.load("u1", NOW)).nextShoot;
      expect(next?.bookingId).toBe("bk-days");
      expect(next?.shootStart).toBe("2026-09-12T00:00:00.000Z");
      expect(next?.shootEnd).toBe("2026-09-25T00:00:00.000Z");
      expect(next?.shootDays).toEqual([
        "2026-09-05",
        "2026-09-12",
        "2026-09-25",
      ]);
    });

    it("RANGE mid-shoot still counts, and reports today", async () => {
      const repo = makeRepo();
      repo.findUpcomingShoots.mockResolvedValue([
        row("bk-mid", {
          shootStart: new Date("2026-09-08T00:00:00.000Z"),
          shootEnd: new Date("2026-09-12T00:00:00.000Z"),
        }),
      ]);
      const { service } = makeService(repo);

      const next = (await service.load("u1", NOW)).nextShoot;
      expect(next?.bookingId).toBe("bk-mid");
      expect(next?.shootStart).toBe("2026-09-10T00:00:00.000Z");
    });

    it("picks the earliest next day across modes, not the earliest start", async () => {
      const repo = makeRepo();
      // Ordered by shootStart the DAYS project comes first, but its next
      // listed day (the 25th) is after the RANGE shoot starting the 20th.
      repo.findUpcomingShoots.mockResolvedValue([
        row("bk-days", {
          shootMode: "DAYS",
          shootDays: ["2026-09-05", "2026-09-25"],
          shootStart: new Date("2026-09-05T00:00:00.000Z"),
          shootEnd: new Date("2026-09-25T00:00:00.000Z"),
        }),
        row("bk-range", {}),
      ]);
      const { service } = makeService(repo);

      const next = (await service.load("u1", NOW)).nextShoot;
      expect(next?.bookingId).toBe("bk-range");
      // An unshifted start keeps its original instant.
      expect(next?.shootStart).toBe("2026-09-20T08:00:00.000Z");
    });
  });

  it("checks every invitation against ONE pre-loaded schedule", async () => {
    // The N+1 this design exists to avoid: a per-card lookup would mean one
    // schedule load per invitation on the busiest read a talent makes.
    const repo = makeRepo();
    repo.listPendingInvitations.mockResolvedValue([
      invitationRow("i1", "p2"),
      invitationRow("i2", "p3"),
      invitationRow("i3", "p4"),
    ]);
    const conflicts = makeConflicts();
    const { service } = makeService(repo, conflicts);

    const hub = await service.load("u1", NOW);

    expect(conflicts.loadSchedule).toHaveBeenCalledTimes(1);
    expect(conflicts.check).toHaveBeenCalledTimes(3);
    expect(hub.invitations).toHaveLength(3);
  });

  it("carries each invitation its own conflict verdict", async () => {
    const repo = makeRepo();
    repo.listPendingInvitations.mockResolvedValue([
      invitationRow("i1", "p2"),
      invitationRow("i2", "p3"),
    ]);
    const conflicts = makeConflicts();
    conflicts.check
      .mockReturnValueOnce({ status: "CONFLICT", items: [] })
      .mockReturnValueOnce({ status: "UNKNOWN", items: [] });
    const { service } = makeService(repo, conflicts);

    const hub = await service.load("u1", NOW);

    expect(hub.invitations.map((i) => i.conflict.status)).toEqual([
      "CONFLICT",
      "UNKNOWN",
    ]);
  });

  it("passes the invitation project so it cannot conflict with itself", async () => {
    const repo = makeRepo();
    repo.listPendingInvitations.mockResolvedValue([invitationRow("i1", "p9")]);
    const conflicts = makeConflicts();
    const { service } = makeService(repo, conflicts);

    await service.load("u1", NOW);

    expect(conflicts.check).toHaveBeenCalledWith(
      { commitments: [] },
      expect.objectContaining({ id: "p9" }),
    );
  });

  it("maps the nearest saved-call deadline", async () => {
    const repo = makeRepo();
    repo.findNextDeadline.mockResolvedValue({
      role: {
        id: "r7",
        title: "Voice",
        project: {
          title: "Ramadan Ad",
          applyDeadline: new Date("2026-09-12T21:00:00Z"),
        },
      },
    });
    const { service } = makeService(repo);

    expect((await service.load("u1", NOW)).nextDeadline).toEqual({
      roleId: "r7",
      roleTitle: "Voice",
      projectTitle: "Ramadan Ad",
      applyDeadline: "2026-09-12T21:00:00.000Z",
    });
  });

  it("passes the counters through unchanged", async () => {
    const repo = makeRepo();
    repo.countPendingApplications.mockResolvedValue(4);
    repo.countSavedDrafts.mockResolvedValue(9);
    repo.countTapesRequested.mockResolvedValue(1);
    repo.countCompletedSince.mockResolvedValue(2);
    const { service } = makeService(repo);

    expect((await service.load("u1", NOW)).counters).toEqual({
      pendingApplications: 4,
      savedDrafts: 9,
      tapesRequested: 1,
      completedThisMonth: 2,
    });
  });
});
