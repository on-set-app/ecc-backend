import { ValidationError } from "../../../common/errors/app-error";

import {
  assertProfileDates,
  findProfileDateIssues,
  profileDataColumns,
  travelGovernoratesColumn,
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

  // UX phase B3a: an old app's BUSY + busyUntil arrives here as
  // NOT_AVAILABLE + availableFrom (busyUntil + 1), so one rule covers both.
  it("measures availableFrom from the Cairo day", () => {
    const from = (availableFrom: string) =>
      findProfileDateIssues(
        { availabilityStatus: "NOT_AVAILABLE", availableFrom },
        NEW_YEAR_IN_CAIRO,
      ).map((i) => i.path.join("."));
    // The UTC day is 2026-12-31, but it is already 2027-01-01 in Cairo.
    expect(from("2027-01-01")).toEqual(["availableFrom"]);
    expect(from("2027-01-02")).toEqual([]);
    expect(from("2028-01-02")).toEqual([]);
    expect(from("2028-01-03")).toEqual(["availableFrom"]);
  });

  it("ignores a status without a day, and an empty body", () => {
    const now = new Date("2026-12-19T10:00:00Z");
    expect(
      findProfileDateIssues(
        { availabilityStatus: "LIMITED", availableFrom: null },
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
        { availabilityStatus: "LIMITED", availableFrom: "2026-12-19" },
        new Date("2026-12-19T10:00:00Z"),
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ValidationError);
    expect(caught).toMatchObject({
      code: "VALIDATION_FAILED",
      status: 400,
      params: { field: "availableFrom" },
    });
  });

  it("passes a valid body", () => {
    expect(() =>
      assertProfileDates(
        { availabilityStatus: "LIMITED", availableFrom: "2027-01-01" },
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

  it("writes availableFrom with the status, and always clears busyUntil", () => {
    expect(
      profileDataColumns({
        availabilityStatus: "NOT_AVAILABLE",
        availableFrom: "2027-01-10",
      }),
    ).toEqual({
      availabilityStatus: "NOT_AVAILABLE",
      availableFrom: new Date("2027-01-10T00:00:00.000Z"),
      busyUntil: null,
    });
    for (const status of ["OPEN", "LIMITED"] as const) {
      expect(profileDataColumns({ availabilityStatus: status })).toEqual({
        availabilityStatus: status,
        availableFrom: null,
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
        availableFrom: null,
      }),
    ).toEqual({
      training: [],
      recentBrands: [],
      notOpenTo: [],
      availabilityStatus: "OPEN",
      availableFrom: null,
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

// UX phase B3a.
describe("travelGovernoratesColumn", () => {
  it("writes nothing without travelReadiness", () => {
    expect(travelGovernoratesColumn(undefined, ["Cairo"], [])).toEqual({});
  });

  it("stores the list sent with SELECTED_GOVERNORATES", () => {
    expect(
      travelGovernoratesColumn("SELECTED_GOVERNORATES", ["Giza"], ["Cairo"]),
    ).toEqual({ travelGovernorates: ["Giza"] });
  });

  it("keeps the stored list when none was sent", () => {
    expect(
      travelGovernoratesColumn("SELECTED_GOVERNORATES", undefined, ["Cairo"]),
    ).toEqual({ travelGovernorates: ["Cairo"] });
  });

  it("refuses SELECTED_GOVERNORATES with no list at all", () => {
    expect(() =>
      travelGovernoratesColumn("SELECTED_GOVERNORATES", undefined, []),
    ).toThrow(ValidationError);
  });

  it("clears the list with any other value, null included", () => {
    for (const readiness of ["ALL_EGYPT", "OWN_GOVERNORATE", null] as const) {
      expect(travelGovernoratesColumn(readiness, null, ["Cairo"])).toEqual({
        travelGovernorates: [],
      });
    }
  });
});
