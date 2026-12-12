import { NotFoundError, ValidationError } from "../../common/errors/app-error";

import { AvailabilityService } from "./availability.service";
import type { AvailabilityRepository } from "./availability.repository";

// =============================================================================
// The talent's calendar: the validation that stops meaningless writes.
// =============================================================================

const NOW = new Date("2026-09-10T09:00:00Z"); // 2026-09-10 in Cairo

function makeRepo() {
  return {
    listDaysInRange: jest.fn().mockResolvedValue([]),
    blockDays: jest.fn().mockResolvedValue(undefined),
    unblockDays: jest.fn().mockResolvedValue(undefined),
  };
}

function makeTalents(profile: { id: string } | null = { id: "t1" }) {
  return { findByUserId: jest.fn().mockResolvedValue(profile) };
}

function makeService(
  repo = makeRepo(),
  talents = makeTalents(),
): { service: AvailabilityService; repo: ReturnType<typeof makeRepo> } {
  const service = new AvailabilityService(
    repo as unknown as AvailabilityRepository,
    talents as never,
  );
  return { service, repo };
}

describe("AvailabilityService.listDays", () => {
  it("returns the repository range verbatim", async () => {
    const repo = makeRepo();
    repo.listDaysInRange.mockResolvedValue(["2026-09-12", "2026-09-13"]);
    const { service } = makeService(repo);

    const result = await service.listDays("u1", "2026-09-01", "2026-09-30");

    expect(result.days).toEqual(["2026-09-12", "2026-09-13"]);
    expect(repo.listDaysInRange).toHaveBeenCalledWith(
      "t1",
      "2026-09-01",
      "2026-09-30",
    );
  });

  it("rejects an inverted range", async () => {
    const { service } = makeService();
    await expect(
      service.listDays("u1", "2026-09-30", "2026-09-01"),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("accepts a single-day range", async () => {
    const { service } = makeService();
    await expect(
      service.listDays("u1", "2026-09-12", "2026-09-12"),
    ).resolves.toEqual({ days: [] });
  });

  it("rejects a range wider than the cap", async () => {
    const { service } = makeService();
    await expect(
      service.listDays("u1", "2026-01-01", "2027-06-01"),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("404s when the caller has no talent profile", async () => {
    const { service } = makeService(makeRepo(), makeTalents(null));
    await expect(
      service.listDays("u1", "2026-09-01", "2026-09-30"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("AvailabilityService.blockDays", () => {
  it("writes the days and echoes them sorted", async () => {
    const { service, repo } = makeService();

    const result = await service.blockDays(
      "u1",
      { days: ["2026-09-14", "2026-09-12"] },
      NOW,
    );

    expect(repo.blockDays).toHaveBeenCalledWith("t1", [
      "2026-09-12",
      "2026-09-14",
    ]);
    expect(result.days).toEqual(["2026-09-12", "2026-09-14"]);
  });

  it("deduplicates before writing", async () => {
    const { service, repo } = makeService();
    await service.blockDays("u1", { days: ["2026-09-12", "2026-09-12"] }, NOW);
    expect(repo.blockDays).toHaveBeenCalledWith("t1", ["2026-09-12"]);
  });

  it("accepts today", async () => {
    const { service, repo } = makeService();
    await service.blockDays("u1", { days: ["2026-09-10"] }, NOW);
    expect(repo.blockDays).toHaveBeenCalledWith("t1", ["2026-09-10"]);
  });

  it("rejects a past day rather than silently dropping it", async () => {
    // Blocking yesterday changes nothing — conflict detection only reads
    // from today forward — so accepting it would write a row that does
    // nothing while reporting success.
    const { service, repo } = makeService();
    await expect(
      service.blockDays("u1", { days: ["2026-09-09"] }, NOW),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(repo.blockDays).not.toHaveBeenCalled();
  });

  it("rejects the whole request when one day of a range is in the past", async () => {
    const { service, repo } = makeService();
    await expect(
      service.blockDays("u1", { days: ["2026-09-09", "2026-09-11"] }, NOW),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(repo.blockDays).not.toHaveBeenCalled();
  });

  it("rejects a day beyond the horizon", async () => {
    const { service } = makeService();
    await expect(
      service.blockDays("u1", { days: ["2030-01-01"] }, NOW),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("accepts a day exactly on the horizon", async () => {
    const { service, repo } = makeService();
    // 2026-09-10 + 365 days = 2027-09-10.
    await service.blockDays("u1", { days: ["2027-09-10"] }, NOW);
    expect(repo.blockDays).toHaveBeenCalledWith("t1", ["2027-09-10"]);
  });
});

describe("AvailabilityService.unblockDays", () => {
  it("unblocks a past day, which blocking would have refused", async () => {
    // Whatever rule was in force when a day was blocked, the talent must
    // always be able to take it back. A row that can be created but never
    // removed is a trap.
    const { service, repo } = makeService();
    await service.unblockDays("u1", { days: ["2020-01-01"] });
    expect(repo.unblockDays).toHaveBeenCalledWith("t1", ["2020-01-01"]);
  });

  it("is a no-op success for a day that was never blocked", async () => {
    const { service } = makeService();
    await expect(
      service.unblockDays("u1", { days: ["2026-09-12"] }),
    ).resolves.toEqual({ days: ["2026-09-12"] });
  });
});
