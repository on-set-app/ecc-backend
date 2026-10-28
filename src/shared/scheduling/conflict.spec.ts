import {
  blockedDayCommitments,
  collapseBlockedDays,
  detectConflicts,
  projectDayWindow,
  toPlatformDay,
  windowsOverlap,
  type Commitment,
} from "./conflict";

// =============================================================================
// Conflict detection. The tests that matter here are the ones asserting what
// is NOT a conflict and what is NOT knowable — a checker that over-reports
// gets dismissed, and one that reports UNKNOWN as NONE gets believed.
// =============================================================================

function booking(
  start: string,
  end: string,
  overrides: Partial<Commitment> = {},
): Commitment {
  return {
    kind: "BOOKING",
    bookingId: "bk1",
    projectId: "p1",
    projectTitle: "Cairo Nights",
    start,
    end,
    ...overrides,
  };
}

describe("toPlatformDay", () => {
  it("resolves an instant to its Cairo calendar day", () => {
    expect(toPlatformDay(new Date("2026-09-12T09:00:00Z"))).toBe("2026-09-12");
  });

  it("rolls a late-evening UTC instant into the next Cairo day", () => {
    // 22:00 UTC is 00:00/01:00 the next morning in Cairo. Resolving days in
    // UTC would put this shoot on the 12th on a screen that says the 13th.
    expect(toPlatformDay(new Date("2026-09-12T22:00:00Z"))).toBe("2026-09-13");
  });

  it("zero-pads single-digit months and days", () => {
    // Lexicographic comparison is only chronological while the width is
    // fixed — "2026-9-5" would sort after "2026-10-01".
    expect(toPlatformDay(new Date("2026-01-05T10:00:00Z"))).toBe("2026-01-05");
  });
});

describe("projectDayWindow", () => {
  it("returns null when the project has no shoot start", () => {
    expect(projectDayWindow(null, null)).toBeNull();
  });

  it("returns null even when only an end date is present", () => {
    // An end with no start is not a window. Inferring one would invent data.
    expect(projectDayWindow(null, new Date("2026-09-14T10:00:00Z"))).toBeNull();
  });

  it("treats a missing end as a one-day shoot, not an open-ended one", () => {
    expect(projectDayWindow(new Date("2026-09-12T10:00:00Z"), null)).toEqual({
      start: "2026-09-12",
      end: "2026-09-12",
    });
  });

  it("spans start to end when both are present", () => {
    expect(
      projectDayWindow(
        new Date("2026-09-12T10:00:00Z"),
        new Date("2026-09-14T18:00:00Z"),
      ),
    ).toEqual({ start: "2026-09-12", end: "2026-09-14" });
  });

  it("clamps an end that precedes the start instead of throwing", () => {
    // The DTO refuses this on write, so a row carrying it is old or
    // hand-edited data — and this runs inside a feed read.
    expect(
      projectDayWindow(
        new Date("2026-09-14T10:00:00Z"),
        new Date("2026-09-12T10:00:00Z"),
      ),
    ).toEqual({ start: "2026-09-14", end: "2026-09-14" });
  });
});

describe("windowsOverlap", () => {
  const week = { start: "2026-09-12", end: "2026-09-16" };

  it("detects a fully contained window", () => {
    expect(
      windowsOverlap(week, { start: "2026-09-13", end: "2026-09-14" }),
    ).toBe(true);
  });

  it("detects a window that contains it", () => {
    expect(
      windowsOverlap(week, { start: "2026-09-01", end: "2026-09-30" }),
    ).toBe(true);
  });

  it("is inclusive at the boundaries", () => {
    // A shoot ending the day another starts is a same-day clash: the talent
    // has one body, and we do not collect call times.
    expect(
      windowsOverlap(week, { start: "2026-09-16", end: "2026-09-20" }),
    ).toBe(true);
    expect(
      windowsOverlap(week, { start: "2026-09-08", end: "2026-09-12" }),
    ).toBe(true);
  });

  it("clears an adjacent but non-touching window", () => {
    expect(
      windowsOverlap(week, { start: "2026-09-17", end: "2026-09-20" }),
    ).toBe(false);
    expect(
      windowsOverlap(week, { start: "2026-09-08", end: "2026-09-11" }),
    ).toBe(false);
  });

  it("compares across month and year boundaries correctly", () => {
    expect(
      windowsOverlap(
        { start: "2026-12-30", end: "2027-01-02" },
        { start: "2027-01-01", end: "2027-01-05" },
      ),
    ).toBe(true);
    expect(
      windowsOverlap(
        { start: "2026-09-30", end: "2026-09-30" },
        { start: "2026-10-01", end: "2026-10-01" },
      ),
    ).toBe(false);
  });
});

describe("collapseBlockedDays", () => {
  it("merges consecutive days into one range", () => {
    expect(
      collapseBlockedDays(["2026-09-12", "2026-09-13", "2026-09-14"]),
    ).toEqual([{ start: "2026-09-12", end: "2026-09-14" }]);
  });

  it("keeps non-consecutive days separate", () => {
    expect(collapseBlockedDays(["2026-09-12", "2026-09-14"])).toEqual([
      { start: "2026-09-12", end: "2026-09-12" },
      { start: "2026-09-14", end: "2026-09-14" },
    ]);
  });

  it("sorts and deduplicates unsorted input", () => {
    expect(
      collapseBlockedDays([
        "2026-09-14",
        "2026-09-12",
        "2026-09-13",
        "2026-09-13",
      ]),
    ).toEqual([{ start: "2026-09-12", end: "2026-09-14" }]);
  });

  it("merges across a month boundary", () => {
    expect(collapseBlockedDays(["2026-09-30", "2026-10-01"])).toEqual([
      { start: "2026-09-30", end: "2026-10-01" },
    ]);
  });

  it("merges across a leap day", () => {
    expect(
      collapseBlockedDays(["2028-02-28", "2028-02-29", "2028-03-01"]),
    ).toEqual([{ start: "2028-02-28", end: "2028-03-01" }]);
  });

  it("returns nothing for no days", () => {
    expect(collapseBlockedDays([])).toEqual([]);
  });
});

describe("detectConflicts", () => {
  it("reports UNKNOWN when the candidate has no dates, even with commitments", () => {
    // The load-bearing test of this whole feature. A dateless project must
    // never come back NONE — a reassurance nobody computed is worse than
    // silence, because the user acts on it.
    const result = detectConflicts(null, [booking("2026-09-12", "2026-09-14")]);
    expect(result.status).toBe("UNKNOWN");
    expect(result.items).toEqual([]);
  });

  it("reports UNKNOWN for a dateless candidate with no commitments either", () => {
    expect(detectConflicts(null, []).status).toBe("UNKNOWN");
  });

  it("reports NONE when a real window clears every commitment", () => {
    const result = detectConflicts({ start: "2026-10-01", end: "2026-10-02" }, [
      booking("2026-09-12", "2026-09-14"),
    ]);
    expect(result.status).toBe("NONE");
    expect(result.items).toEqual([]);
  });

  it("reports NONE when the talent has no commitments at all", () => {
    expect(
      detectConflicts({ start: "2026-10-01", end: "2026-10-02" }, []).status,
    ).toBe("NONE");
  });

  it("reports the colliding commitment with its own window, not the overlap", () => {
    // The dialog says "clashes with Cairo Nights, 12-14 Sep". The
    // intersection alone would name dates the other job does not have.
    const result = detectConflicts({ start: "2026-09-14", end: "2026-09-20" }, [
      booking("2026-09-12", "2026-09-14"),
    ]);
    expect(result.status).toBe("CONFLICT");
    expect(result.items).toEqual([
      {
        kind: "BOOKING",
        bookingId: "bk1",
        projectId: "p1",
        projectTitle: "Cairo Nights",
        start: "2026-09-12",
        end: "2026-09-14",
      },
    ]);
  });

  it("returns every colliding commitment, not just the first", () => {
    const result = detectConflicts({ start: "2026-09-12", end: "2026-09-20" }, [
      booking("2026-09-13", "2026-09-13"),
      booking("2026-09-18", "2026-09-19", {
        bookingId: "bk2",
        projectId: "p2",
      }),
      booking("2026-10-01", "2026-10-02", {
        bookingId: "bk3",
        projectId: "p3",
      }),
    ]);
    expect(result.items.map((i) => i.bookingId)).toEqual(["bk1", "bk2"]);
  });

  it("surfaces blocked days as BLOCKED_DAY with no project context", () => {
    const result = detectConflicts(
      { start: "2026-09-13", end: "2026-09-13" },
      blockedDayCommitments(["2026-09-12", "2026-09-13", "2026-09-14"]),
    );
    expect(result.status).toBe("CONFLICT");
    expect(result.items).toEqual([
      {
        kind: "BLOCKED_DAY",
        bookingId: null,
        projectId: null,
        projectTitle: null,
        start: "2026-09-12",
        end: "2026-09-14",
      },
    ]);
  });

  it("collapses a blocked run into ONE item rather than one per day", () => {
    const result = detectConflicts(
      { start: "2026-09-12", end: "2026-09-14" },
      blockedDayCommitments(["2026-09-12", "2026-09-13", "2026-09-14"]),
    );
    expect(result.items).toHaveLength(1);
  });

  it("ignores commitments on the excluded project", () => {
    // A producer casting one person in two roles of their own production
    // knows about both; warning them trains the user to dismiss the dialog.
    const result = detectConflicts(
      { start: "2026-09-12", end: "2026-09-14" },
      [booking("2026-09-12", "2026-09-14")],
      { excludeProjectId: "p1" },
    );
    expect(result.status).toBe("NONE");
  });

  it("still reports OTHER projects when one project is excluded", () => {
    const result = detectConflicts(
      { start: "2026-09-12", end: "2026-09-14" },
      [
        booking("2026-09-12", "2026-09-14"),
        booking("2026-09-13", "2026-09-13", {
          bookingId: "bk2",
          projectId: "p2",
          projectTitle: "Other Shoot",
        }),
      ],
      { excludeProjectId: "p1" },
    );
    expect(result.items.map((i) => i.projectId)).toEqual(["p2"]);
  });

  it("never excludes a blocked day, whose projectId is null", () => {
    // Guards against `undefined === null` style slips in the exclusion
    // filter: a talent's own blocked day must survive any project exclusion.
    const result = detectConflicts(
      { start: "2026-09-13", end: "2026-09-13" },
      blockedDayCommitments(["2026-09-13"]),
      { excludeProjectId: "p1" },
    );
    expect(result.status).toBe("CONFLICT");
  });
});

// =============================================================================
// Production round 1 — a DAYS project is the set of its days, not min..max.
// =============================================================================
describe("separate shoot days (shootMode DAYS)", () => {
  const days = ["2027-05-02", "2027-05-10"];

  it("projectDayWindow keeps the day list for DAYS and drops it for RANGE", () => {
    const at = (d: string) => new Date(`${d}T00:00:00.000Z`);
    expect(
      projectDayWindow(at("2027-05-02"), at("2027-05-10"), "DAYS", [
        "2027-05-10",
        "2027-05-02",
      ]),
    ).toEqual({ start: "2027-05-02", end: "2027-05-10", days });
    expect(
      projectDayWindow(at("2027-05-02"), at("2027-05-10"), "RANGE", days),
    ).toEqual({ start: "2027-05-02", end: "2027-05-10" });
  });

  it("DAYS with an empty list falls back to the stored window", () => {
    const at = (d: string) => new Date(`${d}T00:00:00.000Z`);
    expect(
      projectDayWindow(at("2027-05-02"), at("2027-05-03"), "DAYS", []),
    ).toEqual({ start: "2027-05-02", end: "2027-05-03" });
  });

  it("a gap day is not a clash (DAYS vs RANGE)", () => {
    const shoot = { start: "2027-05-02", end: "2027-05-10", days };
    expect(
      windowsOverlap(shoot, { start: "2027-05-05", end: "2027-05-06" }),
    ).toBe(false);
    expect(
      windowsOverlap({ start: "2027-05-05", end: "2027-05-06" }, shoot),
    ).toBe(false);
  });

  it("a listed day inside a range is a clash", () => {
    const shoot = { start: "2027-05-02", end: "2027-05-10", days };
    expect(
      windowsOverlap(shoot, { start: "2027-05-09", end: "2027-05-12" }),
    ).toBe(true);
  });

  it("two DAYS projects clash only on a shared day", () => {
    const a = { start: "2027-05-02", end: "2027-05-10", days };
    const b = {
      start: "2027-05-03",
      end: "2027-05-09",
      days: ["2027-05-03", "2027-05-09"],
    };
    const c = {
      start: "2027-05-03",
      end: "2027-05-10",
      days: ["2027-05-03", "2027-05-10"],
    };
    expect(windowsOverlap(a, b)).toBe(false);
    expect(windowsOverlap(a, c)).toBe(true);
  });

  it("RANGE vs RANGE is unchanged", () => {
    expect(
      windowsOverlap(
        { start: "2027-05-02", end: "2027-05-10" },
        { start: "2027-05-05", end: "2027-05-06" },
      ),
    ).toBe(true);
  });

  it("detectConflicts ignores a booking whose days straddle the candidate", () => {
    const booking = {
      kind: "BOOKING" as const,
      bookingId: "b1",
      projectId: "p1",
      projectTitle: "Last Call",
      start: "2027-05-02",
      end: "2027-05-10",
      days,
    };
    expect(
      detectConflicts({ start: "2027-05-04", end: "2027-05-06" }, [booking])
        .status,
    ).toBe("NONE");
    expect(
      detectConflicts({ start: "2027-05-10", end: "2027-05-11" }, [booking])
        .status,
    ).toBe("CONFLICT");
  });
});
