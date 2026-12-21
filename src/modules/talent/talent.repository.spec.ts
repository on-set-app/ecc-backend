import { ageRangeWhere } from "./talent.repository";

// =============================================================================
// Producer talent search — the age-range condition (B3). The SQL itself runs
// in test/integration/playing-age-matching.spec.ts; this pins the shape and
// the dob conversion, which is the one the service used before B3 (local
// calendar date of `new Date()`, `ageMax + 1` years for the older bound).
// =============================================================================

const NOW = new Date(2026, 11, 19, 15, 30);

/** The pre-B3 service formula, kept here as the reference. */
function dobBound(years: number): Date {
  return new Date(NOW.getFullYear() - years, NOW.getMonth(), NOW.getDate());
}

describe("ageRangeWhere", () => {
  it("adds nothing without a range", () => {
    expect(ageRangeWhere(undefined, NOW)).toEqual([]);
    expect(ageRangeWhere({}, NOW)).toEqual([]);
    expect(ageRangeWhere({ min: undefined, max: undefined }, NOW)).toEqual([]);
  });

  it("matches an adult's playing age by overlap, everyone else on dob", () => {
    expect(ageRangeWhere({ min: 25, max: 35 }, NOW)).toEqual([
      {
        OR: [
          {
            isMinor: false,
            playingAgeMin: { not: null, lte: 35 },
            playingAgeMax: { not: null, gte: 25 },
          },
          {
            OR: [
              { playingAgeMin: null },
              { playingAgeMax: null },
              { isMinor: true },
            ],
            dob: { gte: dobBound(36), lte: dobBound(25) },
          },
        ],
      },
    ]);
  });

  it("drops the open end on both branches when only ageMin is given", () => {
    const [where] = ageRangeWhere({ min: 30 }, NOW);
    expect(where.OR).toEqual([
      {
        isMinor: false,
        playingAgeMin: { not: null },
        playingAgeMax: { not: null, gte: 30 },
      },
      {
        OR: [
          { playingAgeMin: null },
          { playingAgeMax: null },
          { isMinor: true },
        ],
        dob: { lte: dobBound(30) },
      },
    ]);
  });

  it("drops the open end on both branches when only ageMax is given", () => {
    const [where] = ageRangeWhere({ max: 40 }, NOW);
    expect(where.OR).toEqual([
      {
        isMinor: false,
        playingAgeMin: { not: null, lte: 40 },
        playingAgeMax: { not: null },
      },
      {
        OR: [
          { playingAgeMin: null },
          { playingAgeMax: null },
          { isMinor: true },
        ],
        dob: { gte: dobBound(41) },
      },
    ]);
  });

  it("reads the clock itself when no date is passed", () => {
    jest.useFakeTimers({ now: NOW });
    try {
      const [where] = ageRangeWhere({ min: 25, max: 35 });
      const dobBranch = (where.OR ?? [])[1] as { dob: unknown };
      expect(dobBranch.dob).toEqual({ gte: dobBound(36), lte: dobBound(25) });
    } finally {
      jest.useRealTimers();
    }
  });
});
