import { projectDayWindow, toPlatformDay } from "./platform-day";

// =============================================================================
// Platform-day helpers: which Cairo day an instant is on, and the day window
// a project's shoot dates describe.
// =============================================================================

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
});
