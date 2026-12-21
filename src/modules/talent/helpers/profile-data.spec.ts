import { ValidationError } from "../../../common/errors/app-error";

import {
  assertProfileDates,
  findProfileDateIssues,
  profileDataColumns,
} from "./profile-data";

// Talent profile phase (B1): the exact Cairo-day re-check and the columns a
// validated write stores.

describe("findProfileDateIssues — exact Cairo calendar", () => {
  // 2026-12-31 22:30 UTC is 2027-01-01 00:30 in Cairo.
  const NEW_YEAR_IN_CAIRO = new Date("2026-12-31T22:30:00.000Z");

  it("accepts the Cairo month, refuses only a later one, and never an aged-out one", () => {
    expect(
      findProfileDateIssues(
        {
          recentBrands: [
            { category: "TECH", month: "2027-01", showBrand: false },
            { category: "TECH", month: "2026-01", showBrand: false },
          ],
        },
        NEW_YEAR_IN_CAIRO,
      ),
    ).toEqual([]);
    expect(
      findProfileDateIssues(
        {
          recentBrands: [
            { category: "TECH", month: "2026-01", showBrand: false },
            { category: "TECH", month: "2025-12", showBrand: false },
            { category: "TECH", month: "2027-02", showBrand: false },
          ],
        },
        NEW_YEAR_IN_CAIRO,
      ).map((i) => i.path.join(".")),
    ).toEqual(["recentBrands.2.month"]);
  });

  it("measures busyUntil from the Cairo day", () => {
    const busy = (busyUntil: string) =>
      findProfileDateIssues(
        { availabilityStatus: "BUSY", busyUntil },
        NEW_YEAR_IN_CAIRO,
      ).map((i) => i.path.join("."));
    // The UTC day is 2026-12-31, but it is already 2027-01-01 in Cairo.
    expect(busy("2026-12-31")).toEqual(["busyUntil"]);
    expect(busy("2027-01-01")).toEqual([]);
    expect(busy("2028-01-01")).toEqual([]);
    expect(busy("2028-01-02")).toEqual(["busyUntil"]);
  });

  it("ignores busyUntil unless the status is BUSY, and an empty body", () => {
    const now = new Date("2026-12-19T10:00:00Z");
    expect(
      findProfileDateIssues(
        { availabilityStatus: "OPEN", busyUntil: null },
        now,
      ),
    ).toEqual([]);
    expect(findProfileDateIssues({}, now)).toEqual([]);
  });
});

describe("assertProfileDates", () => {
  it("throws 400 VALIDATION_FAILED naming the first bad field", () => {
    let caught: unknown;
    try {
      assertProfileDates(
        { availabilityStatus: "BUSY", busyUntil: "2026-01-01" },
        new Date("2026-12-19T10:00:00Z"),
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ValidationError);
    expect(caught).toMatchObject({
      code: "VALIDATION_FAILED",
      status: 400,
      params: { field: "busyUntil" },
    });
  });

  it("passes a valid body", () => {
    expect(() =>
      assertProfileDates(
        { availabilityStatus: "BUSY", busyUntil: "2027-01-01" },
        new Date("2026-12-19T10:00:00Z"),
      ),
    ).not.toThrow();
  });
});

describe("profileDataColumns", () => {
  // A fixed clock: the recent-brands window is measured from it.
  const NOW = new Date("2026-12-19T10:00:00.000Z");

  it("writes nothing for a body without B1 keys", () => {
    expect(profileDataColumns({})).toEqual({});
  });

  it("writes playing age, measurements and chips as given, null included", () => {
    expect(
      profileDataColumns({
        playingAgeMin: null,
        playingAgeMax: null,
        chestCm: 90,
        waistCm: null,
        hipsCm: 95,
        notOpenTo: [],
      }),
    ).toEqual({
      playingAgeMin: null,
      playingAgeMax: null,
      chestCm: 90,
      waistCm: null,
      hipsCm: 95,
      notOpenTo: [],
    });
  });

  it("normalises training and brands to the stored shape", () => {
    expect(
      profileDataColumns(
        {
          training: [
            { title: "Workshop" },
            { title: "Class", place: "AUC", year: 2020 },
          ],
          recentBrands: [
            { category: "CARS", month: "2026-10", showBrand: false },
            {
              category: "TECH",
              month: "2026-11",
              brand: "Nile",
              showBrand: true,
            },
          ],
        },
        NOW,
      ),
    ).toEqual({
      training: [
        { title: "Workshop", place: null, year: null },
        { title: "Class", place: "AUC", year: 2020 },
      ],
      recentBrands: [
        { category: "CARS", month: "2026-10", brand: null, showBrand: false },
        { category: "TECH", month: "2026-11", brand: "Nile", showBrand: true },
      ],
    });
  });

  it("redacts contact details in public text", () => {
    const out = profileDataColumns(
      {
        training: [{ title: "Call 01012345678", place: "mail me@x.com" }],
        recentBrands: [
          {
            category: "TECH",
            month: "2026-11",
            brand: "01012345678",
            showBrand: true,
          },
        ],
      },
      NOW,
    );
    expect(JSON.stringify(out)).not.toContain("01012345678");
    expect(JSON.stringify(out)).not.toContain("me@x.com");
  });

  it("stores busyUntil only with BUSY, and clears it with OPEN / NOT_LOOKING", () => {
    expect(
      profileDataColumns({
        availabilityStatus: "BUSY",
        busyUntil: "2027-01-10",
      }),
    ).toEqual({
      availabilityStatus: "BUSY",
      busyUntil: new Date("2027-01-10T00:00:00.000Z"),
    });
    for (const status of ["OPEN", "NOT_LOOKING"] as const) {
      expect(profileDataColumns({ availabilityStatus: status })).toEqual({
        availabilityStatus: status,
        busyUntil: null,
      });
    }
  });

  it("erases with null: lists store [], availabilityStatus stores OPEN", () => {
    expect(
      profileDataColumns({
        training: null,
        recentBrands: null,
        notOpenTo: null,
        availabilityStatus: null,
        busyUntil: null,
      }),
    ).toEqual({
      training: [],
      recentBrands: [],
      notOpenTo: [],
      availabilityStatus: "OPEN",
      busyUntil: null,
    });
  });

  it("drops recent brands older than the window instead of refusing them", () => {
    const sent = [
      { category: "CARS" as const, month: "2025-11", showBrand: true },
      { category: "TECH" as const, month: "2025-12", showBrand: false },
      { category: "BANKING" as const, month: "2026-12", showBrand: false },
    ];
    expect(profileDataColumns({ recentBrands: sent }, NOW)).toEqual({
      recentBrands: [
        { category: "TECH", month: "2025-12", brand: null, showBrand: false },
        {
          category: "BANKING",
          month: "2026-12",
          brand: null,
          showBrand: false,
        },
      ],
    });
  });

  it("never stores more brands than were sent (at most 10)", () => {
    const sent = Array.from({ length: 10 }, (_, i) => ({
      category: "OTHER" as const,
      month: i === 0 ? "2024-01" : "2026-12",
      showBrand: false,
    }));
    const out = profileDataColumns({ recentBrands: sent }, NOW);
    expect(out.recentBrands).toHaveLength(9);
  });

  it("measures the window from the Cairo month", () => {
    // 2026-12-31 22:30 UTC is already January 2027 in Cairo, so 2026-01
    // is still in the window and 2025-12 has aged out.
    const out = profileDataColumns(
      {
        recentBrands: [
          { category: "TECH", month: "2026-01", showBrand: false },
          { category: "TECH", month: "2025-12", showBrand: false },
        ],
      },
      new Date("2026-12-31T22:30:00.000Z"),
    );
    expect(out.recentBrands?.map((b) => b.month)).toEqual(["2026-01"]);
  });
});
