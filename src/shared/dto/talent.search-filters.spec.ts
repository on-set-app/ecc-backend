import { z } from "zod";

import {
  DiscoverRolesQuery,
  SavedSearchFilters,
  TalentCountQuery,
  TalentCountResult,
  TalentSearchQuery,
  TalentSearchRow,
} from "@shared";

// =============================================================================
// Talent search phase: the query of GET /v1/talents and GET /v1/talents/count,
// and the roles feed's repeatable keys. Every new key is optional, so a build
// that sends none of them gets what it always got.
// =============================================================================

const NOW = new Date("2026-12-22T10:00:00.000Z"); // 12:00 in Cairo

beforeAll(() => jest.useFakeTimers({ now: NOW }));
afterAll(() => jest.useRealTimers());

function issuePaths(result: z.SafeParseReturnType<unknown, unknown>): string[] {
  return result.success ? [] : result.error.issues.map((i) => i.path.join("."));
}

describe("GET /v1/talents — what an older build sends", () => {
  it("parses a request without any new key to the old defaults", () => {
    expect(TalentSearchQuery.parse({})).toEqual({ limit: 20 });
    expect(
      TalentSearchQuery.parse({ category: "ACTOR", governorate: "Cairo" }),
    ).toEqual({ limit: 20, category: ["ACTOR"], governorate: ["Cairo"] });
  });
});

describe("GET /v1/talents — repeatable keys", () => {
  it("takes a key once or repeated (any of them), duplicates once", () => {
    expect(
      TalentSearchQuery.parse({
        governorate: ["Cairo", "Giza", "Cairo"],
        category: ["ACTOR", "MODEL"],
        dialects: ["SAIDI", "EGYPTIAN"],
        languages: "English",
        skills: ["Fencing", "Juggling"],
        hairColor: ["BLACK", "BROWN"],
        build: "SLIM",
      }),
    ).toMatchObject({
      governorate: ["Cairo", "Giza"],
      category: ["ACTOR", "MODEL"],
      dialects: ["SAIDI", "EGYPTIAN"],
      languages: ["English"],
      skills: ["Fencing", "Juggling"],
      hairColor: ["BLACK", "BROWN"],
      build: ["SLIM"],
    });
  });

  it("reads a key repeated more than 20 times (qs makes it an object) in order", () => {
    const governorates = [
      "Cairo",
      "Giza",
      "Alexandria",
      "Qalyubia",
      "Sharqia",
      "Dakahlia",
      "Gharbia",
      "Monufia",
      "Beheira",
      "Kafr El Sheikh",
      "Damietta",
      "Port Said",
      "Ismailia",
      "Suez",
      "North Sinai",
      "South Sinai",
      "Fayoum",
      "Beni Suef",
      "Minya",
      "Asyut",
      "Sohag",
      "Qena",
    ];
    const asObject = Object.fromEntries(governorates.map((g, i) => [i, g]));
    expect(
      TalentSearchQuery.parse({ governorate: asObject }).governorate,
    ).toEqual(governorates);
  });

  it("refuses an unknown value, naming its place", () => {
    expect(
      issuePaths(
        TalentSearchQuery.safeParse({ dialects: ["SAIDI", "KLINGON"] }),
      ),
    ).toEqual(["dialects.1"]);
    expect(
      issuePaths(TalentSearchQuery.safeParse({ languages: "Klingon" })),
    ).toEqual(["languages.0"]);
    expect(
      issuePaths(TalentSearchQuery.safeParse({ governorate: "Atlantis" })),
    ).toEqual(["governorate.0"]);
  });

  it("takes the nine languages by their English names only", () => {
    for (const language of [
      "Arabic",
      "English",
      "French",
      "German",
      "Italian",
      "Spanish",
      "Turkish",
      "Russian",
      "Chinese",
    ]) {
      expect(
        TalentSearchQuery.parse({ languages: language }).languages,
      ).toEqual([language]);
    }
    expect(TalentSearchQuery.safeParse({ languages: "english" }).success).toBe(
      false,
    );
  });

  it("takes up to ten skills", () => {
    const skills = Array.from({ length: 11 }, (_, i) => `Skill ${i}`);
    expect(
      TalentSearchQuery.safeParse({ skills: skills.slice(0, 10) }).success,
    ).toBe(true);
    expect(issuePaths(TalentSearchQuery.safeParse({ skills }))).toEqual([
      "skills",
    ]);
    expect(issuePaths(TalentSearchQuery.safeParse({ skills: "" }))).toEqual([
      "skills.0",
    ]);
  });
});

describe("GET /v1/talents — height, free-from, reel, sort and maybe", () => {
  it("takes a height range in cm, either end open", () => {
    expect(
      TalentSearchQuery.parse({ heightMin: "160", heightMax: "185" }),
    ).toMatchObject({ heightMin: 160, heightMax: 185 });
    expect(TalentSearchQuery.parse({ heightMin: "100" }).heightMin).toBe(100);
    for (const bad of ["99", "231", "170.5", "tall"]) {
      expect(TalentSearchQuery.safeParse({ heightMax: bad }).success).toBe(
        false,
      );
    }
  });

  it("refuses a range whose minimum is above its maximum", () => {
    expect(
      issuePaths(
        TalentSearchQuery.safeParse({ heightMin: "190", heightMax: "170" }),
      ),
    ).toEqual(["heightMin"]);
    expect(
      issuePaths(TalentSearchQuery.safeParse({ ageMin: "40", ageMax: "30" })),
    ).toEqual(["ageMin"]);
    expect(
      TalentCountQuery.safeParse({ heightMin: "190", heightMax: "170" })
        .success,
    ).toBe(false);
  });

  it("takes a free-from day of today or later in Cairo", () => {
    expect(TalentSearchQuery.parse({ freeFrom: "2026-12-22" }).freeFrom).toBe(
      "2026-12-22",
    );
    expect(TalentSearchQuery.parse({ freeFrom: "2027-01-05" }).freeFrom).toBe(
      "2027-01-05",
    );
    for (const bad of ["2026-12-21", "2026-02-30", "22/12/2026", "soon"]) {
      expect(
        issuePaths(TalentSearchQuery.safeParse({ freeFrom: bad })),
      ).toEqual(["freeFrom"]);
    }
  });

  it("takes hasReel and includeMaybe only as true", () => {
    expect(
      TalentSearchQuery.parse({ hasReel: "true", includeMaybe: "true" }),
    ).toMatchObject({ hasReel: true, includeMaybe: true });
    for (const bad of ["false", "1", "yes"]) {
      expect(TalentSearchQuery.safeParse({ hasReel: bad }).success).toBe(false);
      expect(TalentSearchQuery.safeParse({ includeMaybe: bad }).success).toBe(
        false,
      );
    }
  });

  it("takes the two sorts, and no sort for the order it always had", () => {
    expect(TalentSearchQuery.parse({ sort: "BEST_FIT" }).sort).toBe("BEST_FIT");
    expect(TalentSearchQuery.parse({ sort: "RECENT" }).sort).toBe("RECENT");
    expect(TalentSearchQuery.parse({}).sort).toBeUndefined();
    expect(TalentSearchQuery.safeParse({ sort: "NEWEST" }).success).toBe(false);
  });
});

describe("GET /v1/talents/count", () => {
  it("takes the search's filters and suggest, and no page keys", () => {
    expect(
      TalentCountQuery.parse({
        governorate: "Cairo",
        suggest: "true",
        cursor: "x",
        limit: "5",
        sort: "RECENT",
      }),
    ).toEqual({ governorate: ["Cairo"], suggest: true });
  });

  it("answers with capped counts and at most three suggestions", () => {
    expect(
      TalentCountResult.parse({
        exact: 0,
        maybe: 0,
        without: [
          { filter: "skills", value: "Fencing", count: 12 },
          { filter: "hasReel", count: 3 },
        ],
      }),
    ).toBeTruthy();
    expect(TalentCountResult.safeParse({ exact: 101, maybe: 0 }).success).toBe(
      false,
    );
    expect(
      TalentCountResult.safeParse({
        exact: 0,
        maybe: 0,
        without: Array.from({ length: 4 }, () => ({
          filter: "gender",
          count: 1,
        })),
      }).success,
    ).toBe(false);
  });
});

describe("TalentSearchRow.missing", () => {
  it("is absent on an exact row and names at least one detail on a maybe", () => {
    const base = TalentSearchRow.safeParse({});
    expect(base.success).toBe(false);
    const shape = TalentSearchRow.shape.missing;
    expect(shape.safeParse(undefined).success).toBe(true);
    expect(shape.safeParse(["HEIGHT", "FREE_FROM"]).success).toBe(true);
    expect(shape.safeParse([]).success).toBe(false);
    expect(shape.safeParse(["EYES"]).success).toBe(false);
  });
});

describe("GET /v1/discover/roles — repeatable keys and fitsMe", () => {
  it("takes one or several types and governorates", () => {
    expect(
      DiscoverRolesQuery.parse({
        category: ["ACTOR", "MODEL"],
        governorate: "Cairo",
        fitsMe: "true",
      }),
    ).toMatchObject({
      category: ["ACTOR", "MODEL"],
      governorate: ["Cairo"],
      fitsMe: true,
    });
    expect(DiscoverRolesQuery.parse({})).not.toHaveProperty("fitsMe");
  });

  it("keeps a saved search to one value per facet, as stored", () => {
    expect(
      SavedSearchFilters.parse({ category: "ACTOR", governorate: "Cairo" }),
    ).toEqual({ category: "ACTOR", governorate: "Cairo" });
    expect(
      SavedSearchFilters.safeParse({ governorate: ["Cairo", "Giza"] }).success,
    ).toBe(false);
  });
});
