import {
  applyDeadlineCutoff,
  applyDeadlineDay,
  hasApplyDeadlinePassed,
} from "./apply-deadline";

// =============================================================================
// Production round 4 (G): an apply deadline is a Cairo calendar day.
// Applications stay open through the whole deadline day and close at the
// first instant of the next Cairo day — whatever time of day the client
// encoded the date at.
// =============================================================================

const at = (iso: string): Date => new Date(iso);

describe("applyDeadlineDay", () => {
  it.each([
    // The DateField encoding: the picked day at 00:00Z (02:00 in Cairo).
    ["2027-01-10T00:00:00.000Z", "2027-01-10"],
    // The same day sent as Cairo midnight (UTC+2 in winter).
    ["2027-01-09T22:00:00.000Z", "2027-01-10"],
    // The last instant of the Cairo day, and the first of the next.
    ["2027-01-10T21:59:59.999Z", "2027-01-10"],
    ["2027-01-10T22:00:00.000Z", "2027-01-11"],
    // Summer time (UTC+3): 21:00Z is already tomorrow in Cairo.
    ["2026-07-10T21:00:00.000Z", "2026-07-11"],
  ])("puts %s on %s", (iso, day) => {
    expect(applyDeadlineDay(at(iso))).toBe(day);
  });
});

describe("applyDeadlineCutoff", () => {
  it.each([
    // 23:30 on the 15th in Cairo → the 15th began at 22:00Z on the 14th.
    ["2026-01-15T21:30:00.000Z", "2026-01-14T22:00:00.000Z"],
    // 00:30 on the 16th in Cairo → the 16th began at 22:00Z on the 15th.
    ["2026-01-15T22:30:00.000Z", "2026-01-15T22:00:00.000Z"],
    // Summer: midnight is 21:00Z.
    ["2026-07-10T09:00:00.000Z", "2026-07-09T21:00:00.000Z"],
    // Spring-forward day (2026-04-24): 00:00 does not exist, the day starts
    // at 01:00 local, which is the same instant as 00:00 UTC+2.
    ["2026-04-24T09:00:00.000Z", "2026-04-23T22:00:00.000Z"],
    // Fall-back day (2026-10-29) is 25 hours long; late that night it is
    // still the 29th.
    ["2026-10-29T21:30:00.000Z", "2026-10-28T21:00:00.000Z"],
  ])("at %s is the start of today in Cairo (%s)", (now, cutoff) => {
    expect(applyDeadlineCutoff(at(now)).toISOString()).toBe(cutoff);
  });
});

describe("hasApplyDeadlinePassed", () => {
  const deadline = at("2026-01-15T00:00:00.000Z"); // the 15th, DateField style

  it("is open all through the deadline day in Cairo", () => {
    // 02:00, 12:00 and 23:59 on the 15th in Cairo.
    expect(
      hasApplyDeadlinePassed(deadline, at("2026-01-15T00:00:00.000Z")),
    ).toBe(false);
    expect(
      hasApplyDeadlinePassed(deadline, at("2026-01-15T10:00:00.000Z")),
    ).toBe(false);
    expect(
      hasApplyDeadlinePassed(deadline, at("2026-01-15T21:59:59.999Z")),
    ).toBe(false);
  });

  it("has passed from the first instant of the next Cairo day", () => {
    expect(
      hasApplyDeadlinePassed(deadline, at("2026-01-15T22:00:00.000Z")),
    ).toBe(true);
  });

  it("reads a deadline sent as Cairo midnight the same way", () => {
    const cairoMidnight = at("2026-01-14T22:00:00.000Z"); // also the 15th
    expect(
      hasApplyDeadlinePassed(cairoMidnight, at("2026-01-15T21:59:00.000Z")),
    ).toBe(false);
    expect(
      hasApplyDeadlinePassed(cairoMidnight, at("2026-01-15T22:00:00.000Z")),
    ).toBe(true);
  });

  it("treats a deadline later today as open and yesterday's as passed", () => {
    const now = at("2026-01-15T10:00:00.000Z");
    expect(hasApplyDeadlinePassed(at("2026-01-15T20:00:00.000Z"), now)).toBe(
      false,
    );
    expect(hasApplyDeadlinePassed(at("2026-01-14T00:00:00.000Z"), now)).toBe(
      true,
    );
  });
});
