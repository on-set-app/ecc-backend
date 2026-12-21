import type { Prisma } from "@prisma/client";

import { adultCutoff, minorTalentWhere } from "../project/minor-roles-cleanup";

import { ageRangeWhere } from "./talent.repository";

// =============================================================================
// Producer talent search — the age-range condition (B3, and the hidden-age
// privacy fix). The SQL itself runs in test/integration/playing-age-matching
// .spec.ts and hidden-age-search.spec.ts; this pins the shape and the dob
// conversion, which is the one the service used before B3 (local calendar
// date of `new Date()`, `ageMax + 1` years for the older bound).
// =============================================================================

const NOW = new Date(2026, 11, 19, 15, 30);
const CUTOFF = adultCutoff(NOW);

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

  it("matches an adult's playing age by overlap, minors and adults who show their age on dob", () => {
    expect(ageRangeWhere({ min: 25, max: 35 }, NOW)).toEqual([
      {
        OR: [
          {
            isMinor: false,
            dob: { lte: CUTOFF },
            playingAgeMin: { not: null, lte: 35 },
            playingAgeMax: { not: null, gte: 25 },
          },
          {
            OR: [
              { isMinor: true },
              { dob: { gt: CUTOFF } },
              {
                hideAge: false,
                OR: [{ playingAgeMin: null }, { playingAgeMax: null }],
              },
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
        dob: { lte: CUTOFF },
        playingAgeMin: { not: null },
        playingAgeMax: { not: null, gte: 30 },
      },
      {
        OR: [
          { isMinor: true },
          { dob: { gt: CUTOFF } },
          {
            hideAge: false,
            OR: [{ playingAgeMin: null }, { playingAgeMax: null }],
          },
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
        dob: { lte: CUTOFF },
        playingAgeMin: { not: null, lte: 40 },
        playingAgeMax: { not: null },
      },
      {
        OR: [
          { isMinor: true },
          { dob: { gt: CUTOFF } },
          {
            hideAge: false,
            OR: [{ playingAgeMin: null }, { playingAgeMax: null }],
          },
        ],
        dob: { gte: dobBound(41) },
      },
    ]);
  });

  it("counts a minor by the flag or the dob, the shape minorTalentWhere uses", () => {
    const [where] = ageRangeWhere({ min: 18 }, NOW);
    const [adultBranch, dobBranch] = where.OR as Array<
      Record<string, unknown> & { OR?: unknown[] }
    >;
    // The dob branch takes every minor by minorTalentWhere's own test...
    expect(dobBranch.OR).toEqual(
      expect.arrayContaining(
        minorTalentWhere(NOW).OR as Prisma.TalentProfileWhereInput[],
      ),
    );
    // ...and the playing-age branch is its complement: flag false, dob on or
    // before the same cutoff (dob is NOT NULL).
    expect(adultBranch).toMatchObject({
      isMinor: false,
      dob: { lte: CUTOFF },
    });
  });

  // The four groups an age search sorts talents into (see ageRangeWhere).
  describe("hidden age", () => {
    type Branch = Record<string, unknown> & {
      OR?: Array<Record<string, unknown>>;
    };
    const branches = () => {
      const [where] = ageRangeWhere({ min: 30, max: 40 }, NOW);
      const [playing, byDob] = where.OR as Branch[];
      return { playing, byDob };
    };

    it("group 1: matches an adult's playing age whatever hideAge says", () => {
      const { playing } = branches();
      expect(playing).not.toHaveProperty("hideAge");
      expect(playing).toMatchObject({ isMinor: false, dob: { lte: CUTOFF } });
    });

    it("group 2: matches a minor, by flag or dob, on dob whatever hideAge says", () => {
      const { byDob } = branches();
      // Standalone alternatives, so hideAge never narrows them.
      expect(byDob.OR).toEqual(
        expect.arrayContaining(
          minorTalentWhere(NOW).OR as Prisma.TalentProfileWhereInput[],
        ),
      );
      expect(byDob.dob).toEqual({ gte: dobBound(41), lte: dobBound(30) });
    });

    it("groups 3 and 4: an adult with no playing age is matched on dob only while they show their age", () => {
      const { byDob } = branches();
      const adultsOnDob = (byDob.OR ?? []).filter(
        (alt) => !("isMinor" in alt) && !("dob" in alt),
      );
      // The only other way into the dob branch: no playing age AND hideAge
      // off. A hidden-age adult without one matches neither branch.
      expect(adultsOnDob).toEqual([
        {
          hideAge: false,
          OR: [{ playingAgeMin: null }, { playingAgeMax: null }],
        },
      ]);
    });

    it("applies only with an age range: no range, no condition", () => {
      expect(ageRangeWhere(undefined, NOW)).toEqual([]);
    });
  });

  it("reads the clock itself when no date is passed", () => {
    jest.useFakeTimers({ now: NOW });
    try {
      const [where] = ageRangeWhere({ min: 25, max: 35 });
      const [adultBranch, dobBranch] = (where.OR ?? []) as Array<{
        dob: unknown;
      }>;
      expect(dobBranch.dob).toEqual({ gte: dobBound(36), lte: dobBound(25) });
      expect(adultBranch.dob).toEqual({ lte: CUTOFF });
    } finally {
      jest.useRealTimers();
    }
  });
});
