import { z } from "zod";

import {
  addCalendarDays,
  CreateTalentProfileInput,
  isBusyUntilInRange,
  isCalendarDay,
  isCalendarMonth,
  isFutureMonth,
  isRecentBrandMonth,
  lenientPlatformDays,
  monthsBetween,
  refineTalentProfileData,
  TalentProfileFields,
  TalentPublicView,
  UpdateTalentProfileInput,
} from "./talent";

// =============================================================================
// Talent profile phase (B1) — the new talent data on POST / PATCH
// /v1/talents/me. Day and month rules read the clock, so every test runs at a
// fixed instant: 2026-12-19 10:00 UTC (12:00 in Cairo).
// =============================================================================

const NOW = new Date("2026-12-19T10:00:00.000Z");

const BASE = {
  displayName: "Salma",
  gender: "FEMALE",
  dob: "1998-03-01T00:00:00.000Z",
  governorate: "Cairo",
  categories: ["ACTOR"],
} as const;

beforeAll(() => {
  jest.useFakeTimers({ now: NOW });
});
afterAll(() => {
  jest.useRealTimers();
});

/** Both schemas, for the rules that must hold on create AND on PATCH. */
const BOTH = [
  [
    "create",
    (body: object) => CreateTalentProfileInput.safeParse({ ...BASE, ...body }),
  ],
  ["update", (body: object) => UpdateTalentProfileInput.safeParse(body)],
] as const;

function issuePaths(result: z.SafeParseReturnType<unknown, unknown>): string[] {
  return result.success ? [] : result.error.issues.map((i) => i.path.join("."));
}

describe("date helpers", () => {
  it("recognises real months and days", () => {
    expect(isCalendarMonth("2026-12")).toBe(true);
    expect(isCalendarMonth("2026-13")).toBe(false);
    expect(isCalendarMonth("2026-1")).toBe(false);
    expect(isCalendarMonth("2026-12-01")).toBe(false);
    expect(isCalendarDay("2028-02-29")).toBe(true);
    expect(isCalendarDay("2026-02-29")).toBe(false);
    expect(isCalendarDay("2026-02-30")).toBe(false);
    expect(isCalendarDay("2026-12-19T00:00:00Z")).toBe(false);
  });

  it("does calendar arithmetic", () => {
    expect(addCalendarDays("2026-12-19", 365)).toBe("2027-12-19");
    expect(addCalendarDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(monthsBetween("2025-12", "2026-12")).toBe(12);
    expect(monthsBetween("2027-01", "2026-12")).toBe(-1);
  });

  it("keeps a recent brand month within 0..12 months back", () => {
    expect(isRecentBrandMonth("2026-12", "2026-12")).toBe(true);
    expect(isRecentBrandMonth("2025-12", "2026-12")).toBe(true);
    expect(isRecentBrandMonth("2025-11", "2026-12")).toBe(false);
    expect(isRecentBrandMonth("2027-01", "2026-12")).toBe(false);
    expect(isRecentBrandMonth("nope", "2026-12")).toBe(false);
  });

  it("knows a future month", () => {
    expect(isFutureMonth("2027-01", "2026-12")).toBe(true);
    expect(isFutureMonth("2026-12", "2026-12")).toBe(false);
    expect(isFutureMonth("2001-01", "2026-12")).toBe(false);
    expect(isFutureMonth("nope", "2026-12")).toBe(false);
  });

  it("keeps busyUntil from today up to 365 days ahead", () => {
    expect(isBusyUntilInRange("2026-12-19", "2026-12-19")).toBe(true);
    expect(isBusyUntilInRange("2027-12-19", "2026-12-19")).toBe(true);
    expect(isBusyUntilInRange("2027-12-20", "2026-12-19")).toBe(false);
    expect(isBusyUntilInRange("2026-12-18", "2026-12-19")).toBe(false);
    expect(isBusyUntilInRange("2026-02-30", "2026-01-01")).toBe(false);
  });

  it("reads today as the UTC day of now or of now + 3 hours", () => {
    expect(lenientPlatformDays(new Date("2026-12-19T10:00:00Z"))).toEqual([
      "2026-12-19",
    ]);
    // 22:30 UTC is already the next day in Cairo.
    expect(lenientPlatformDays(new Date("2026-12-31T22:30:00Z"))).toEqual([
      "2026-12-31",
      "2027-01-01",
    ]);
  });
});

describe("playing age", () => {
  it.each(BOTH)(
    "%s: accepts both numbers, min ≤ max, bounds included",
    (_, parse) => {
      expect(parse({ playingAgeMin: 13, playingAgeMax: 99 }).success).toBe(
        true,
      );
      expect(parse({ playingAgeMin: 25, playingAgeMax: 25 }).success).toBe(
        true,
      );
    },
  );

  it.each(BOTH)("%s: accepts both null (erase)", (_, parse) => {
    const r = parse({ playingAgeMin: null, playingAgeMax: null });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data).toMatchObject({
        playingAgeMin: null,
        playingAgeMax: null,
      });
    }
  });

  it.each(BOTH)("%s: refuses one alone", (_, parse) => {
    expect(issuePaths(parse({ playingAgeMin: 20 }))).toEqual(["playingAgeMax"]);
    expect(issuePaths(parse({ playingAgeMax: 30 }))).toEqual(["playingAgeMin"]);
    expect(issuePaths(parse({ playingAgeMin: null }))).toEqual([
      "playingAgeMax",
    ]);
  });

  it.each(BOTH)("%s: refuses a number with a null", (_, parse) => {
    expect(
      issuePaths(parse({ playingAgeMin: 20, playingAgeMax: null })),
    ).toEqual(["playingAgeMax"]);
    expect(
      issuePaths(parse({ playingAgeMin: null, playingAgeMax: 30 })),
    ).toEqual(["playingAgeMin"]);
  });

  it.each(BOTH)("%s: refuses min > max", (_, parse) => {
    expect(issuePaths(parse({ playingAgeMin: 31, playingAgeMax: 30 }))).toEqual(
      ["playingAgeMin"],
    );
  });

  it.each(BOTH)("%s: refuses out-of-range and fractional ages", (_, parse) => {
    expect(parse({ playingAgeMin: 12, playingAgeMax: 20 }).success).toBe(false);
    expect(parse({ playingAgeMin: 20, playingAgeMax: 100 }).success).toBe(
      false,
    );
    expect(parse({ playingAgeMin: 20.5, playingAgeMax: 30 }).success).toBe(
      false,
    );
  });
});

describe("training", () => {
  const entry = { title: "Acting workshop", place: "Studio Misr", year: 2024 };

  it.each(BOTH)(
    "%s: accepts entries with or without place and year",
    (_, parse) => {
      const r = parse({ training: [entry, { title: "Voice class" }] });
      expect(r.success).toBe(true);
      if (r.success) {
        expect((r.data as { training: unknown[] }).training).toEqual([
          entry,
          { title: "Voice class" },
        ]);
      }
      expect(parse({ training: [] }).success).toBe(true);
    },
  );

  it.each(BOTH)("%s: caps the list at 10", (_, parse) => {
    const ten = Array.from({ length: 10 }, (_, i) => ({ title: `T${i}` }));
    expect(parse({ training: ten }).success).toBe(true);
    expect(parse({ training: [...ten, { title: "T10" }] }).success).toBe(false);
  });

  it.each(BOTH)("%s: bounds title, place and year", (_, parse) => {
    for (const bad of [
      { title: "" },
      { title: "   " },
      { title: "x".repeat(81) },
      { title: "ok", place: "" },
      { title: "ok", place: "x".repeat(81) },
      { title: "ok", year: 1949 },
      { title: "ok", year: 2101 },
      { title: "ok", year: 2020.5 },
      { place: "no title" },
    ]) {
      expect(parse({ training: [bad] }).success).toBe(false);
    }
    expect(
      parse({
        training: [
          { title: "x".repeat(80), place: "y".repeat(80), year: 1950 },
        ],
      }).success,
    ).toBe(true);
    expect(parse({ training: [{ title: "ok", year: 2100 }] }).success).toBe(
      true,
    );
  });

  it.each(BOTH)("%s: accepts null (erase, stored as [])", (_, parse) => {
    const r = parse({ training: null });
    expect(r.success).toBe(true);
    if (r.success)
      expect((r.data as { training: unknown }).training).toBeNull();
  });
});

describe("recentBrands", () => {
  it.each(BOTH)("%s: accepts this month back to 12 months ago", (_, parse) => {
    const r = parse({
      recentBrands: [
        {
          category: "TELECOM",
          month: "2026-12",
          brand: "Nile Mobile",
          showBrand: true,
        },
        { category: "BANKING", month: "2025-12" },
      ],
    });
    expect(r.success).toBe(true);
    if (r.success) {
      // showBrand defaults to false.
      expect((r.data as { recentBrands: unknown[] }).recentBrands).toEqual([
        {
          category: "TELECOM",
          month: "2026-12",
          brand: "Nile Mobile",
          showBrand: true,
        },
        { category: "BANKING", month: "2025-12", showBrand: false },
      ]);
    }
  });

  it.each(BOTH)(
    "%s: refuses a future month, and lets an aged-out one through (the API drops it)",
    (_, parse) => {
      expect(
        issuePaths(
          parse({ recentBrands: [{ category: "CARS", month: "2027-01" }] }),
        ),
      ).toEqual(["recentBrands.0.month"]);
      expect(
        parse({ recentBrands: [{ category: "CARS", month: "2025-11" }] })
          .success,
      ).toBe(true);
      expect(
        parse({ recentBrands: [{ category: "CARS", month: "2001-01" }] })
          .success,
      ).toBe(true);
    },
  );

  it.each(BOTH)("%s: accepts null (erase, stored as [])", (_, parse) => {
    expect(parse({ recentBrands: null }).success).toBe(true);
  });

  it.each(BOTH)(
    "%s: refuses a malformed month, unknown category, long brand",
    (_, parse) => {
      for (const bad of [
        { category: "CARS", month: "2026-1" },
        { category: "CARS", month: "2026-12-01" },
        { category: "CARS", month: "2026-13" },
        { category: "SPORTS", month: "2026-12" },
        { category: "CARS", month: "2026-12", brand: "" },
        { category: "CARS", month: "2026-12", brand: "x".repeat(61) },
        { category: "CARS", month: "2026-12", showBrand: "yes" },
        { month: "2026-12" },
      ]) {
        expect(parse({ recentBrands: [bad] }).success).toBe(false);
      }
      expect(
        parse({
          recentBrands: [
            { category: "CARS", month: "2026-12", brand: "x".repeat(60) },
          ],
        }).success,
      ).toBe(true);
    },
  );

  it.each(BOTH)("%s: caps the list at 10 and accepts [] (none)", (_, parse) => {
    const ten = Array.from({ length: 10 }, () => ({
      category: "TECH",
      month: "2026-06",
    }));
    expect(parse({ recentBrands: ten }).success).toBe(true);
    expect(parse({ recentBrands: [...ten, ten[0]] }).success).toBe(false);
    expect(parse({ recentBrands: [] }).success).toBe(true);
  });

  it("reads the current month leniently at a Cairo month boundary", () => {
    // 2026-12-31 22:30 UTC is 2027-01-01 00:30 in Cairo: January is this
    // month there, and the API re-checks the exact day.
    jest.setSystemTime(new Date("2026-12-31T22:30:00.000Z"));
    try {
      const r = UpdateTalentProfileInput.safeParse({
        recentBrands: [{ category: "TECH", month: "2027-01" }],
      });
      expect(r.success).toBe(true);
    } finally {
      jest.setSystemTime(NOW);
    }
  });
});

describe("notOpenTo", () => {
  it.each(BOTH)("%s: accepts chip values, deduped", (_, parse) => {
    const r = parse({ notOpenTo: ["مايوه", "محتوى سياسي", "مايوه"] });
    expect(r.success).toBe(true);
    if (r.success) {
      expect((r.data as { notOpenTo: string[] }).notOpenTo).toEqual([
        "مايوه",
        "محتوى سياسي",
      ]);
    }
    expect(parse({ notOpenTo: [] }).success).toBe(true);
  });

  it.each(BOTH)(
    "%s: refuses values outside the chips, and accepts null (erase)",
    (_, parse) => {
      expect(parse({ notOpenTo: ["Swimwear"] }).success).toBe(false);
      expect(parse({ notOpenTo: null }).success).toBe(true);
    },
  );
});

describe("chestCm / waistCm / hipsCm", () => {
  it.each(BOTH)("%s: accept 40–200 and null", (_, parse) => {
    for (const key of ["chestCm", "waistCm", "hipsCm"]) {
      expect(parse({ [key]: 40 }).success).toBe(true);
      expect(parse({ [key]: 200 }).success).toBe(true);
      expect(parse({ [key]: null }).success).toBe(true);
      expect(parse({ [key]: 39 }).success).toBe(false);
      expect(parse({ [key]: 201 }).success).toBe(false);
      expect(parse({ [key]: 90.5 }).success).toBe(false);
    }
  });
});

describe("availabilityStatus / busyUntil", () => {
  it.each(BOTH)(
    "%s: null status erases (stored as OPEN) and takes no day",
    (_, parse) => {
      expect(parse({ availabilityStatus: null }).success).toBe(true);
      expect(parse({ availabilityStatus: null, busyUntil: null }).success).toBe(
        true,
      );
      expect(
        issuePaths(
          parse({ availabilityStatus: null, busyUntil: "2026-12-25" }),
        ),
      ).toEqual(["busyUntil"]);
    },
  );

  it.each(BOTH)("%s: OPEN and NOT_LOOKING need no day", (_, parse) => {
    expect(parse({ availabilityStatus: "OPEN" }).success).toBe(true);
    expect(parse({ availabilityStatus: "NOT_LOOKING" }).success).toBe(true);
    // null is the cleared state they write anyway.
    expect(parse({ availabilityStatus: "OPEN", busyUntil: null }).success).toBe(
      true,
    );
  });

  it.each(BOTH)("%s: refuses a day with OPEN or NOT_LOOKING", (_, parse) => {
    for (const status of ["OPEN", "NOT_LOOKING"]) {
      expect(
        issuePaths(
          parse({ availabilityStatus: status, busyUntil: "2027-01-10" }),
        ),
      ).toEqual(["busyUntil"]);
    }
  });

  it.each(BOTH)(
    "%s: BUSY needs a day from today up to 365 days ahead",
    (_, parse) => {
      expect(
        parse({ availabilityStatus: "BUSY", busyUntil: "2026-12-19" }).success,
      ).toBe(true);
      expect(
        parse({ availabilityStatus: "BUSY", busyUntil: "2027-12-19" }).success,
      ).toBe(true);
      for (const busyUntil of [undefined, null, "2026-12-17", "2027-12-21"]) {
        expect(
          issuePaths(parse({ availabilityStatus: "BUSY", busyUntil })),
        ).toEqual(["busyUntil"]);
      }
    },
  );

  it.each(BOTH)(
    "%s: refuses busyUntil without availabilityStatus",
    (_, parse) => {
      expect(issuePaths(parse({ busyUntil: "2027-01-10" }))).toEqual([
        "busyUntil",
      ]);
      expect(issuePaths(parse({ busyUntil: null }))).toEqual(["busyUntil"]);
    },
  );

  it.each(BOTH)("%s: refuses an unknown status and a bad day", (_, parse) => {
    expect(parse({ availabilityStatus: "AWAY" }).success).toBe(false);
    for (const busyUntil of [
      "2027-02-30",
      "27-01-10",
      "2027-01-10T00:00:00Z",
    ]) {
      expect(parse({ availabilityStatus: "BUSY", busyUntil }).success).toBe(
        false,
      );
    }
  });

  it("takes an injected clock", () => {
    const issues: z.IssueData[] = [];
    const ctx = {
      addIssue: (issue: z.IssueData) => issues.push(issue),
      path: [],
    } as unknown as z.RefinementCtx;
    refineTalentProfileData(
      { availabilityStatus: "BUSY", busyUntil: "2030-06-01" },
      ctx,
      new Date("2030-01-01T12:00:00Z"),
    );
    expect(issues).toEqual([]);
    refineTalentProfileData(
      { availabilityStatus: "BUSY", busyUntil: "2030-06-01" },
      ctx,
      NOW,
    );
    expect(issues).toHaveLength(1);
  });
});

describe("absent keys stay absent", () => {
  it("an update that touches none of the B1 keys parses to none of them", () => {
    const r = UpdateTalentProfileInput.safeParse({ bio: "hi" });
    expect(r.success).toBe(true);
    if (r.success) {
      for (const key of [
        "playingAgeMin",
        "playingAgeMax",
        "training",
        "recentBrands",
        "notOpenTo",
        "chestCm",
        "waistCm",
        "hipsCm",
        "availabilityStatus",
        "busyUntil",
      ]) {
        expect(r.data).not.toHaveProperty(key);
      }
    }
  });

  it("keeps the unrefined field object for clients that reshape it", () => {
    expect(TalentProfileFields.shape).toHaveProperty("playingAgeMin");
    expect(
      TalentProfileFields.partial().safeParse({ playingAgeMin: 20 }).success,
    ).toBe(true);
  });
});

describe("TalentPublicView (B1 keys)", () => {
  it("parses a view from an older server that has none of them", () => {
    const shape = TalentPublicView.shape;
    for (const key of [
      "playingAgeMin",
      "playingAgeMax",
      "training",
      "recentBrands",
      "notOpenTo",
      "chestCm",
      "waistCm",
      "hipsCm",
      "availabilityStatus",
      "busyUntil",
    ] as const) {
      expect(shape[key].isOptional()).toBe(true);
    }
  });
});
