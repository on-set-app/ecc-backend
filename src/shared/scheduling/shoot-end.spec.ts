import { shootDayToIso } from "../dto/project";

import { platformDayStartUtc } from "./platform-day";
import {
  hasShootEnded,
  nextShootDay,
  shootEndCutoff,
  shootEndsAt,
} from "./shoot-end";

// =============================================================================
// When a shoot is over. shootEnd is the LAST shoot day, stored as an instant
// on that day (a DAYS project derives it as `${day}T00:00:00.000Z`; the mobile
// DateField sends the same). Comparing that instant to `now` ended the shoot
// at the START of its last day — talent were blocked from applying, bookings
// completed and roles closed while the cameras were still rolling. A shoot
// ends when its last day ends, in Cairo.
// =============================================================================

const at = (iso: string): Date => new Date(iso);

describe("shootEndsAt — the start of the Cairo day after the last shoot day", () => {
  it("winter, UTC+2: last day 2026-01-15 ends at 2026-01-15T22:00Z", () => {
    expect(shootEndsAt(at(shootDayToIso("2026-01-15"))).toISOString()).toBe(
      "2026-01-15T22:00:00.000Z",
    );
  });

  it("summer, UTC+3 (DST): last day 2026-07-15 ends at 2026-07-15T21:00Z", () => {
    expect(shootEndsAt(at(shootDayToIso("2026-07-15"))).toISOString()).toBe(
      "2026-07-15T21:00:00.000Z",
    );
  });

  it("reads a Cairo-local-midnight encoding of the same day the same way", () => {
    // 2026-07-14T21:00Z is 00:00 on the 15th in Cairo.
    expect(shootEndsAt(at("2026-07-14T21:00:00.000Z")).toISOString()).toBe(
      "2026-07-15T21:00:00.000Z",
    );
  });

  it("spans the DST-end night: last day 2026-10-29 (+3) ends at Friday 00:00 +2", () => {
    expect(shootEndsAt(at(shootDayToIso("2026-10-29"))).toISOString()).toBe(
      "2026-10-29T22:00:00.000Z",
    );
  });

  it("spans the DST-start night: last day 2026-04-23 ends at the first instant of the 24th", () => {
    // Egypt springs 00:00 → 01:00 on 2026-04-24; the 24th starts at 22:00Z.
    expect(shootEndsAt(at(shootDayToIso("2026-04-23"))).toISOString()).toBe(
      "2026-04-23T22:00:00.000Z",
    );
  });
});

describe("hasShootEnded", () => {
  const lastDay = at(shootDayToIso("2026-07-15"));

  it("is still running throughout the last day (UTC+3)", () => {
    expect(hasShootEnded(lastDay, at("2026-07-15T00:00:00.000Z"))).toBe(false);
    expect(hasShootEnded(lastDay, at("2026-07-15T20:59:59.999Z"))).toBe(false);
  });

  it("has ended from the first instant of the next Cairo day", () => {
    expect(hasShootEnded(lastDay, at("2026-07-15T21:00:00.000Z"))).toBe(true);
  });

  it("winter (UTC+2): ends at 22:00Z, not 21:00Z", () => {
    const winter = at(shootDayToIso("2026-01-15"));
    expect(hasShootEnded(winter, at("2026-01-15T21:30:00.000Z"))).toBe(false);
    expect(hasShootEnded(winter, at("2026-01-15T22:00:00.000Z"))).toBe(true);
  });

  it("RANGE and DAYS projects share the rule — both store the last day in shootEnd", () => {
    // DAYS: shootEnd derived from the last listed day.
    const daysEnd = at(shootDayToIso(["2026-07-10", "2026-07-15"].sort()[1]));
    // RANGE: whatever instant the client sent on the last day.
    const rangeEnd = at("2026-07-15T09:00:00.000Z");
    for (const end of [daysEnd, rangeEnd]) {
      expect(hasShootEnded(end, at("2026-07-15T18:00:00.000Z"))).toBe(false);
      expect(hasShootEnded(end, at("2026-07-16T06:00:00.000Z"))).toBe(true);
    }
  });
});

describe("shootEndCutoff — the SQL bound: ended ⇔ shootEnd < cutoff", () => {
  it("is the start of today in Cairo", () => {
    expect(shootEndCutoff(at("2026-07-16T06:00:00.000Z")).toISOString()).toBe(
      "2026-07-15T21:00:00.000Z",
    );
    expect(shootEndCutoff(at("2026-01-16T06:00:00.000Z")).toISOString()).toBe(
      "2026-01-15T22:00:00.000Z",
    );
  });

  it("uses the Cairo day, not the UTC day, just after Cairo midnight", () => {
    // 22:30Z on the 15th is 01:30 on the 16th in Cairo (UTC+3).
    expect(shootEndCutoff(at("2026-07-15T22:30:00.000Z")).toISOString()).toBe(
      "2026-07-15T21:00:00.000Z",
    );
  });

  it("agrees with hasShootEnded at every boundary", () => {
    const end = at(shootDayToIso("2026-07-15"));
    for (const now of [
      "2026-07-15T20:59:59.999Z",
      "2026-07-15T21:00:00.000Z",
      "2026-01-15T21:59:59.999Z",
    ]) {
      expect(end < shootEndCutoff(at(now))).toBe(hasShootEnded(end, at(now)));
    }
  });

  it("shifts by whole Cairo days for a grace window", () => {
    // Ended ≥ 7 days ago ⇔ last day ≤ today − 8 ⇔ shootEnd < start of (today − 7).
    expect(
      shootEndCutoff(at("2026-07-22T06:00:00.000Z"), 7).toISOString(),
    ).toBe("2026-07-14T21:00:00.000Z");
    // Across the DST-end night the offset changes; the bound is still midnight.
    expect(
      shootEndCutoff(at("2026-11-02T06:00:00.000Z"), 7).toISOString(),
    ).toBe(platformDayStartUtc("2026-10-26").toISOString());
    expect(platformDayStartUtc("2026-10-26").toISOString()).toBe(
      "2026-10-25T21:00:00.000Z",
    );
  });
});

describe("nextShootDay — the next (or current) shoot day on or after today", () => {
  it("RANGE before it starts: the start day", () => {
    expect(
      nextShootDay({ start: "2026-09-20", end: "2026-09-22" }, "2026-09-10"),
    ).toBe("2026-09-20");
  });

  it("RANGE mid-shoot: today still counts", () => {
    expect(
      nextShootDay({ start: "2026-09-08", end: "2026-09-12" }, "2026-09-10"),
    ).toBe("2026-09-10");
    expect(
      nextShootDay({ start: "2026-09-08", end: "2026-09-10" }, "2026-09-10"),
    ).toBe("2026-09-10");
  });

  it("RANGE that has ended: none", () => {
    expect(
      nextShootDay({ start: "2026-09-01", end: "2026-09-09" }, "2026-09-10"),
    ).toBeNull();
  });

  it("DAYS: the first listed day ≥ today, skipping gap days", () => {
    const window = {
      start: "2026-09-05",
      end: "2026-09-25",
      days: ["2026-09-05", "2026-09-12", "2026-09-25"],
    };
    expect(nextShootDay(window, "2026-09-10")).toBe("2026-09-12");
    expect(nextShootDay(window, "2026-09-12")).toBe("2026-09-12");
    expect(nextShootDay(window, "2026-09-26")).toBeNull();
  });

  it("no dates: none", () => {
    expect(nextShootDay(null, "2026-09-10")).toBeNull();
  });
});
