import {
  MODELING_TALENT_CATEGORIES,
  TalentCategoryValues,
  type TalentCategory,
} from "../enums";

import {
  categoriesMatch,
  isModelingCategory,
  matchingCategories,
} from "./categories-match";

// =============================================================================
// Round 4 set 3, contract §1.2, and the five types (decision 2026-12-22): two
// values match when they read as the same one of the five. Every modeling
// value reads as MODEL (the kind is a detail) and EXTRA reads as ACTOR.
// =============================================================================

describe("categoriesMatch", () => {
  it("matches a MODEL role to MODEL and every modeling kind", () => {
    expect(categoriesMatch(["MODEL"], ["MODEL"])).toBe(true);
    for (const kind of MODELING_TALENT_CATEGORIES) {
      expect(categoriesMatch(["MODEL"], [kind])).toBe(true);
    }
  });

  it("matches a specific kind to that kind or to a talent still on MODEL", () => {
    expect(categoriesMatch(["FASHION_MODEL"], ["FASHION_MODEL"])).toBe(true);
    expect(categoriesMatch(["FASHION_MODEL"], ["MODEL"])).toBe(true);
    expect(categoriesMatch(["PARTS_MODEL"], ["ACTOR", "MODEL"])).toBe(true);
  });

  it("matches two different kinds: both read as Model", () => {
    expect(categoriesMatch(["FASHION_MODEL"], ["BEAUTY_MODEL"])).toBe(true);
    expect(
      categoriesMatch(["FITNESS_MODEL"], ["PARTS_MODEL", "BEAUTY_MODEL"]),
    ).toBe(true);
  });

  it("matches Extra and Actor both ways: Extra reads as Actor", () => {
    expect(categoriesMatch(["EXTRA"], ["ACTOR"])).toBe(true);
    expect(categoriesMatch(["ACTOR"], ["EXTRA"])).toBe(true);
    expect(categoriesMatch(["EXTRA"], ["COMMERCIAL_TALENT"])).toBe(false);
    expect(categoriesMatch(["EXTRA"], ["MODEL"])).toBe(false);
  });

  it("keeps every other type an exact match, VOICE_OVER included", () => {
    expect(categoriesMatch(["VOICE_OVER"], ["VOICE_OVER"])).toBe(true);
    expect(categoriesMatch(["VOICE_OVER"], ["ACTOR"])).toBe(false);
    expect(categoriesMatch(["ACTOR"], ["MODEL"])).toBe(false);
    expect(categoriesMatch(["MODEL"], ["ACTOR", "EXTRA"])).toBe(false);
    expect(categoriesMatch(["EXTRA", "ACTOR"], ["ACTOR"])).toBe(true);
  });

  it("matches nothing against an empty side", () => {
    expect(categoriesMatch([], ["MODEL"])).toBe(false);
    expect(categoriesMatch(["MODEL"], [])).toBe(false);
  });

  it("is symmetric for every pair of values", () => {
    for (const a of TalentCategoryValues) {
      for (const b of TalentCategoryValues) {
        expect({ a, b, match: categoriesMatch([a], [b]) }).toEqual({
          a,
          b,
          match: categoriesMatch([b], [a]),
        });
      }
    }
  });
});

describe("matchingCategories", () => {
  it("expands MODEL to the whole family", () => {
    expect(matchingCategories(["MODEL"])).toEqual([
      "MODEL",
      "FASHION_MODEL",
      "BEAUTY_MODEL",
      "FITNESS_MODEL",
      "PARTS_MODEL",
    ]);
  });

  it("expands a specific kind to the whole family, the kind first", () => {
    expect(matchingCategories(["BEAUTY_MODEL"])).toEqual([
      "BEAUTY_MODEL",
      "FASHION_MODEL",
      "FITNESS_MODEL",
      "PARTS_MODEL",
      "MODEL",
    ]);
  });

  it("pairs Actor with Extra and leaves the other types alone", () => {
    expect(matchingCategories(["ACTOR"])).toEqual(["ACTOR", "EXTRA"]);
    expect(matchingCategories(["VOICE_OVER", "EXTRA"])).toEqual([
      "VOICE_OVER",
      "EXTRA",
      "ACTOR",
    ]);
    expect(matchingCategories(["CONTENT_CREATOR"])).toEqual([
      "CONTENT_CREATOR",
    ]);
  });

  it("dedupes across inputs, keeping first-seen order", () => {
    expect(matchingCategories(["ACTOR", "FASHION_MODEL", "MODEL"])).toEqual([
      "ACTOR",
      "EXTRA",
      "FASHION_MODEL",
      "BEAUTY_MODEL",
      "FITNESS_MODEL",
      "PARTS_MODEL",
      "MODEL",
    ]);
    expect(matchingCategories([])).toEqual([]);
  });

  it("finds exactly the talents categoriesMatch accepts, for every pair", () => {
    for (const role of TalentCategoryValues) {
      const set = matchingCategories([role]);
      for (const talent of TalentCategoryValues) {
        expect({ role, talent, inSet: set.includes(talent) }).toEqual({
          role,
          talent,
          inSet: categoriesMatch([role], [talent]),
        });
      }
    }
  });
});

describe("isModelingCategory", () => {
  it("is true for MODEL and the four kinds only", () => {
    const family = TalentCategoryValues.filter((c: TalentCategory) =>
      isModelingCategory(c),
    );
    expect(family.sort()).toEqual(
      ["MODEL", ...MODELING_TALENT_CATEGORIES].sort(),
    );
  });
});
