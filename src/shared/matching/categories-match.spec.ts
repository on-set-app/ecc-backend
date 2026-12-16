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
// Round 4 set 3, contract §1.2: MODEL on a role or filter means "any modeling
// type"; a specific kind also matches a talent who still holds MODEL.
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

  it("never matches two different kinds", () => {
    expect(categoriesMatch(["FASHION_MODEL"], ["BEAUTY_MODEL"])).toBe(false);
    expect(
      categoriesMatch(["FITNESS_MODEL"], ["PARTS_MODEL", "BEAUTY_MODEL"]),
    ).toBe(false);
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

  it("adds MODEL to a specific kind and leaves other types alone", () => {
    expect(matchingCategories(["BEAUTY_MODEL"])).toEqual([
      "BEAUTY_MODEL",
      "MODEL",
    ]);
    expect(matchingCategories(["ACTOR"])).toEqual(["ACTOR"]);
    expect(matchingCategories(["VOICE_OVER", "EXTRA"])).toEqual([
      "VOICE_OVER",
      "EXTRA",
    ]);
  });

  it("dedupes across inputs, keeping first-seen order", () => {
    expect(matchingCategories(["ACTOR", "FASHION_MODEL", "MODEL"])).toEqual([
      "ACTOR",
      "FASHION_MODEL",
      "MODEL",
      "BEAUTY_MODEL",
      "FITNESS_MODEL",
      "PARTS_MODEL",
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
