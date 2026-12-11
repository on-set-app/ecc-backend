import {
  assertDeadlineChange,
  assertDeadlineForSubmit,
  assertDeadlineIfSet,
  type DeadlineDates,
} from "./apply-deadline.rules";

// =============================================================================
// Production round 4 (G) — required project dates. Every comparison is
// between Cairo calendar days, and the same day is allowed both ways.
// =============================================================================

// 12:00 on 2027-01-10 in Cairo (UTC+2).
const NOW = new Date("2027-01-10T10:00:00.000Z");
const day = (d: string): Date => new Date(`${d}T00:00:00.000Z`);

const dates = (
  applyDeadline: Date | null,
  shootStart: Date | null = day("2027-02-01"),
): DeadlineDates => ({ applyDeadline, shootStart });

const code = (fn: () => void): string | undefined => {
  try {
    fn();
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

const REQUIRED = "PROJECT_APPLY_DEADLINE_REQUIRED";
const PAST = "PROJECT_APPLY_DEADLINE_PAST";
const AFTER_SHOOT = "PROJECT_APPLY_DEADLINE_AFTER_SHOOT";

describe("assertDeadlineForSubmit", () => {
  it("requires a deadline", () => {
    expect(code(() => assertDeadlineForSubmit(dates(null), NOW))).toBe(
      REQUIRED,
    );
  });

  it("refuses a deadline on a day before today in Cairo", () => {
    expect(
      code(() => assertDeadlineForSubmit(dates(day("2027-01-09")), NOW)),
    ).toBe(PAST);
  });

  it("allows a deadline of today, even though its 00:00Z instant has passed", () => {
    expect(
      code(() => assertDeadlineForSubmit(dates(day("2027-01-10")), NOW)),
    ).toBeUndefined();
  });

  it("reads today by the Cairo clock, not UTC", () => {
    // 00:30 on the 11th in Cairo is still the 10th in UTC.
    const justAfterCairoMidnight = new Date("2027-01-10T22:30:00.000Z");
    expect(
      code(() =>
        assertDeadlineForSubmit(
          dates(day("2027-01-10")),
          justAfterCairoMidnight,
        ),
      ),
    ).toBe(PAST);
  });

  it("refuses a deadline on a day after the shoot starts", () => {
    expect(
      code(() =>
        assertDeadlineForSubmit(
          dates(day("2027-02-02"), day("2027-02-01")),
          NOW,
        ),
      ),
    ).toBe(AFTER_SHOOT);
  });

  it("allows a deadline on the shoot-start day, whatever the times of day", () => {
    // Deadline late on the 1st (Cairo), shoot stored at 00:00Z on the 1st.
    const lateOnTheFirst = new Date("2027-02-01T21:00:00.000Z");
    expect(
      code(() =>
        assertDeadlineForSubmit(dates(lateOnTheFirst, day("2027-02-01")), NOW),
      ),
    ).toBeUndefined();
  });

  it("compares the shoot start by its Cairo day too", () => {
    // Shoot start sent as Cairo midnight of the 1st (22:00Z on 31 Jan).
    const cairoMidnight = new Date("2027-01-31T22:00:00.000Z");
    expect(
      code(() =>
        assertDeadlineForSubmit(dates(day("2027-02-01"), cairoMidnight), NOW),
      ),
    ).toBeUndefined();
  });

  it("reports PAST before AFTER_SHOOT", () => {
    expect(
      code(() =>
        assertDeadlineForSubmit(
          dates(day("2027-01-05"), day("2027-01-04")),
          NOW,
        ),
      ),
    ).toBe(PAST);
  });
});

describe("assertDeadlineIfSet (create, reopen)", () => {
  it("lets a draft open without a deadline", () => {
    expect(code(() => assertDeadlineIfSet(dates(null), NOW))).toBeUndefined();
  });

  it("applies the day rules to a deadline that is sent", () => {
    expect(code(() => assertDeadlineIfSet(dates(day("2027-01-09")), NOW))).toBe(
      PAST,
    );
    expect(
      code(() =>
        assertDeadlineIfSet(dates(day("2027-02-05"), day("2027-02-01")), NOW),
      ),
    ).toBe(AFTER_SHOOT);
  });

  it("skips AFTER_SHOOT when there is no shoot start yet", () => {
    expect(
      code(() => assertDeadlineIfSet(dates(day("2027-06-01"), null), NOW)),
    ).toBeUndefined();
  });
});

describe("assertDeadlineChange (update)", () => {
  const live = { required: true };
  const draft = { required: false };

  it("checks nothing when neither the deadline nor the shoot start moves", () => {
    // A legacy live project: deadline long past and after the shoot start.
    const stored = dates(day("2026-01-01"), day("2025-12-01"));
    expect(
      code(() => assertDeadlineChange(stored, stored, live, NOW)),
    ).toBeUndefined();
  });

  it("checks nothing for a legacy live project with no deadline", () => {
    const stored = dates(null);
    expect(
      code(() => assertDeadlineChange(stored, stored, live, NOW)),
    ).toBeUndefined();
  });

  it("treats a re-encoded instant on the same Cairo day as no change", () => {
    // Stored at 00:00Z of 1 Jan 2026 (past); a client re-sends the same day
    // as Cairo midnight (22:00Z on 31 Dec).
    const stored = dates(day("2026-01-01"));
    const next = dates(new Date("2025-12-31T22:00:00.000Z"));
    expect(
      code(() => assertDeadlineChange(stored, next, live, NOW)),
    ).toBeUndefined();
  });

  it("refuses moving the deadline to a past day", () => {
    expect(
      code(() =>
        assertDeadlineChange(
          dates(day("2027-01-20")),
          dates(day("2027-01-09")),
          draft,
          NOW,
        ),
      ),
    ).toBe(PAST);
  });

  it("allows moving the deadline to today", () => {
    expect(
      code(() =>
        assertDeadlineChange(
          dates(day("2027-01-20")),
          dates(day("2027-01-10")),
          live,
          NOW,
        ),
      ),
    ).toBeUndefined();
  });

  it("refuses moving the deadline past the shoot start", () => {
    expect(
      code(() =>
        assertDeadlineChange(
          dates(day("2027-01-20")),
          dates(day("2027-02-03")),
          draft,
          NOW,
        ),
      ),
    ).toBe(AFTER_SHOOT);
  });

  it("refuses moving the shoot start before the stored deadline", () => {
    expect(
      code(() =>
        assertDeadlineChange(
          dates(day("2027-01-25"), day("2027-02-01")),
          dates(day("2027-01-25"), day("2027-01-20")),
          live,
          NOW,
        ),
      ),
    ).toBe(AFTER_SHOOT);
  });

  it("does not call an unchanged past deadline PAST when only the shoot moves", () => {
    // The casting closed weeks ago; the producer moves the shoot for the
    // people already booked.
    expect(
      code(() =>
        assertDeadlineChange(
          dates(day("2026-12-01"), day("2027-02-01")),
          dates(day("2026-12-01"), day("2027-02-08")),
          live,
          NOW,
        ),
      ),
    ).toBeUndefined();
  });

  it("refuses clearing the deadline of a live project", () => {
    expect(
      code(() =>
        assertDeadlineChange(dates(day("2027-01-20")), dates(null), live, NOW),
      ),
    ).toBe(REQUIRED);
  });

  it("lets a draft clear its deadline", () => {
    expect(
      code(() =>
        assertDeadlineChange(dates(day("2027-01-20")), dates(null), draft, NOW),
      ),
    ).toBeUndefined();
  });

  it("does not demand a deadline when a deadline-less live project moves its shoot", () => {
    expect(
      code(() =>
        assertDeadlineChange(
          dates(null, day("2027-02-01")),
          dates(null, day("2027-02-08")),
          live,
          NOW,
        ),
      ),
    ).toBeUndefined();
  });

  it("checks nothing against a shoot start that was cleared", () => {
    expect(
      code(() =>
        assertDeadlineChange(
          dates(day("2027-03-01"), day("2027-02-01")),
          dates(day("2027-03-01"), null),
          draft,
          NOW,
        ),
      ),
    ).toBeUndefined();
  });
});
