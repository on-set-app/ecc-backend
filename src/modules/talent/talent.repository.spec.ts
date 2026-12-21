import type { Prisma } from "@prisma/client";

import { adultCutoff, minorTalentWhere } from "../project/minor-roles-cleanup";

import { ageRangeWhere } from "./talent.repository";

// =============================================================================
// Producer talent search — the age-range condition (B3). The SQL itself runs
// in test/integration/playing-age-matching.spec.ts; this pins the shape and
// the dob conversion, which is the one the service used before B3 (local
// calendar date of `new Date()`, `ageMax + 1` years for the older bound).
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

  it("matches an adult's playing age by overlap, everyone else on dob", () => {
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
              { playingAgeMin: null },
              { playingAgeMax: null },
              { isMinor: true },
              { dob: { gt: CUTOFF } },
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
          { playingAgeMin: null },
          { playingAgeMax: null },
          { isMinor: true },
          { dob: { gt: CUTOFF } },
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
          { playingAgeMin: null },
          { playingAgeMax: null },
          { isMinor: true },
          { dob: { gt: CUTOFF } },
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
