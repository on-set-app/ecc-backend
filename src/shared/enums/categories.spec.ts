import { CATEGORY_META } from "../taxonomy/categories";
import { TalentCategoryField } from "../dto/category";
import {
  CreateTalentProfileInput,
  TALENT_CATEGORIES_INPUT_MAX,
  UpdateTalentProfileInput,
} from "../dto/talent";
import {
  ANY_MODELING_CATEGORY,
  coerceTalentCategory,
  DESIGN_TALENT_TYPES,
  designTalentTypeOf,
  designTalentTypes,
  keepStoredExtra,
  LEGACY_TALENT_CATEGORY_MAP,
  LegacyTalentCategoryValues,
  MODELING_TALENT_CATEGORIES,
  modelingKindsOf,
  normalizeTalentCategories,
  PICKABLE_TALENT_CATEGORIES,
  TalentCategoryInputValues,
  TalentCategoryValues,
  TalentPromptValues,
} from "./index";

// =============================================================================
// Round 4 set 3 (decisions 1 and 5) — talent types → 9. VOICE_OVER, retired
// to ACTOR in round 3, is canonical again; the four modeling kinds are new;
// MODEL stays as the transitional "modeling, kind not said yet" value. The
// Phase 2 legacy four are still accepted on input and coerced as before.
// =============================================================================

const PROFILE = {
  displayName: "Salma",
  dob: "1995-04-02T00:00:00.000Z",
  gender: "FEMALE",
  governorate: "Cairo",
} as const;

describe("Talent categories", () => {
  it("emits the nine types plus MODEL, in picker order with MODEL last", () => {
    expect(TalentCategoryValues).toEqual([
      "ACTOR",
      "COMMERCIAL_TALENT",
      "FASHION_MODEL",
      "BEAUTY_MODEL",
      "FITNESS_MODEL",
      "PARTS_MODEL",
      "CONTENT_CREATOR",
      "VOICE_OVER",
      "EXTRA",
      "MODEL",
    ]);
  });

  it("offers every type but MODEL in new pickers, in the same order", () => {
    expect(PICKABLE_TALENT_CATEGORIES).toEqual(
      TalentCategoryValues.filter((value) => value !== ANY_MODELING_CATEGORY),
    );
    expect(PICKABLE_TALENT_CATEGORIES).toHaveLength(9);
  });

  it("names the modeling family", () => {
    expect(ANY_MODELING_CATEGORY).toBe("MODEL");
    expect(MODELING_TALENT_CATEGORIES).toEqual([
      "FASHION_MODEL",
      "BEAUTY_MODEL",
      "FITNESS_MODEL",
      "PARTS_MODEL",
    ]);
    for (const kind of MODELING_TALENT_CATEGORIES) {
      expect(TalentCategoryValues).toContain(kind);
    }
  });

  it("no longer treats VOICE_OVER as legacy", () => {
    expect(LegacyTalentCategoryValues).toEqual([
      "DANCER",
      "SINGER",
      "PRESENTER",
      "PROMOTER",
    ]);
    expect(Object.keys(LEGACY_TALENT_CATEGORY_MAP)).not.toContain("VOICE_OVER");
    expect(TalentCategoryInputValues).toContain("VOICE_OVER");
  });

  it("keeps VOICE_OVER and MODEL as sent", () => {
    expect(coerceTalentCategory("VOICE_OVER")).toBe("VOICE_OVER");
    expect(TalentCategoryField.parse("VOICE_OVER")).toBe("VOICE_OVER");
    expect(coerceTalentCategory("MODEL")).toBe("MODEL");
    expect(TalentCategoryField.parse("MODEL")).toBe("MODEL");
    expect(TalentCategoryField.parse("PARTS_MODEL")).toBe("PARTS_MODEL");
  });

  it("keeps the Phase 2 legacy mapping", () => {
    expect(coerceTalentCategory("DANCER")).toBe("COMMERCIAL_TALENT");
    expect(coerceTalentCategory("SINGER")).toBe("COMMERCIAL_TALENT");
    expect(coerceTalentCategory("PRESENTER")).toBe("CONTENT_CREATOR");
    expect(coerceTalentCategory("PROMOTER")).toBe("CONTENT_CREATOR");
    expect(coerceTalentCategory("NOT_A_CATEGORY")).toBeUndefined();
    expect(() => TalentCategoryField.parse("NOT_A_CATEGORY")).toThrow();
  });

  it("normalizes without folding VOICE_OVER into ACTOR", () => {
    expect(normalizeTalentCategories(["MODEL", "VOICE_OVER", "ACTOR"])).toEqual(
      ["MODEL", "VOICE_OVER", "ACTOR"],
    );
    expect(
      normalizeTalentCategories(["DANCER", "SINGER", "COMMERCIAL_TALENT"]),
    ).toEqual(["COMMERCIAL_TALENT"]);
  });

  it("still saves an old build's categories, MODEL included", () => {
    const parsed = CreateTalentProfileInput.safeParse({
      ...PROFILE,
      categories: ["ACTOR", "MODEL", "EXTRA", "CONTENT_CREATOR", "DANCER"],
    });
    expect(parsed.success && parsed.data.categories).toEqual([
      "ACTOR",
      "MODEL",
      "EXTRA",
      "CONTENT_CREATOR",
      "COMMERCIAL_TALENT",
    ]);
  });

  it("takes up to 12 raw values, so all ten types fit", () => {
    expect(TALENT_CATEGORIES_INPUT_MAX).toBe(12);
    const all = CreateTalentProfileInput.safeParse({
      ...PROFILE,
      categories: [...TalentCategoryValues, "DANCER", "PROMOTER"],
    });
    expect(all.success && all.data.categories).toEqual([
      ...TalentCategoryValues,
    ]);
    const tooMany = CreateTalentProfileInput.safeParse({
      ...PROFILE,
      categories: [...TalentCategoryValues, "DANCER", "SINGER", "PRESENTER"],
    });
    expect(tooMany.success).toBe(false);
    expect(
      CreateTalentProfileInput.safeParse({ ...PROFILE, categories: [] })
        .success,
    ).toBe(false);
  });

  it("lets a PATCH swap MODEL for modeling kinds and add VOICE_OVER", () => {
    const parsed = UpdateTalentProfileInput.safeParse({
      categories: ["FASHION_MODEL", "BEAUTY_MODEL", "VOICE_OVER"],
    });
    expect(parsed.success && parsed.data.categories).toEqual([
      "FASHION_MODEL",
      "BEAUTY_MODEL",
      "VOICE_OVER",
    ]);
  });

  it("has display metadata for exactly the canonical categories, in picker order", () => {
    expect(CATEGORY_META.map((meta) => meta.value)).toEqual([
      ...TalentCategoryValues,
    ]);
  });

  it("gives every category a blurb, MODEL one that says the kind is open", () => {
    for (const meta of CATEGORY_META) {
      expect(meta.blurb.ar).toBeTruthy();
      expect(meta.blurb.en).toBeTruthy();
    }
    const byValue = new Map(CATEGORY_META.map((m) => [m.value, m]));
    expect(byValue.get("VOICE_OVER")?.label).toEqual({
      ar: "أداء صوتي",
      en: "Voice acting",
    });
    expect(byValue.get("MODEL")?.label).toEqual({
      ar: "موديل (أي نوع)",
      en: "Modeling (any type)",
    });
    expect(byValue.get(ANY_MODELING_CATEGORY)?.blurb).toEqual({
      ar: "موديل، النوع لسه متحددش",
      en: "Modeling, kind not chosen yet",
    });
  });
});

describe("Talent prompts", () => {
  it("names the two one-time prompts", () => {
    expect(TalentPromptValues).toEqual(["MODELING_KIND", "VOICE_ACTING_BACK"]);
  });
});

// The five types (decision 2026-12-22).
describe("the design's five talent types", () => {
  it("offers five, in picker order", () => {
    expect(DESIGN_TALENT_TYPES).toEqual([
      "ACTOR",
      "COMMERCIAL_TALENT",
      "MODEL",
      "CONTENT_CREATOR",
      "VOICE_OVER",
    ]);
  });

  it("reads every stored value as one of the five", () => {
    for (const value of TalentCategoryValues) {
      expect(DESIGN_TALENT_TYPES).toContain(designTalentTypeOf(value));
    }
    expect(designTalentTypeOf("EXTRA")).toBe("ACTOR");
    for (const kind of MODELING_TALENT_CATEGORIES) {
      expect(designTalentTypeOf(kind)).toBe("MODEL");
    }
    expect(designTalentTypeOf("DANCER")).toBeUndefined();
  });

  it("folds a stored list: deduped, in picker order", () => {
    expect(
      designTalentTypes([
        "VOICE_OVER",
        "EXTRA",
        "BEAUTY_MODEL",
        "ACTOR",
        "PARTS_MODEL",
      ]),
    ).toEqual(["ACTOR", "MODEL", "VOICE_OVER"]);
    expect(designTalentTypes(["MODEL"])).toEqual(["MODEL"]);
    expect(designTalentTypes([])).toEqual([]);
  });

  it("keeps the modeling kinds as the detail, in picker order", () => {
    expect(
      modelingKindsOf(["PARTS_MODEL", "ACTOR", "FASHION_MODEL", "MODEL"]),
    ).toEqual(["FASHION_MODEL", "PARTS_MODEL"]);
    expect(modelingKindsOf(["MODEL"])).toEqual([]);
  });

  describe("keepStoredExtra", () => {
    it("keeps a stored Extra while the write keeps Actor", () => {
      expect(keepStoredExtra(["EXTRA"], ["ACTOR"])).toEqual(["ACTOR", "EXTRA"]);
      expect(keepStoredExtra(["ACTOR", "EXTRA"], ["ACTOR", "MODEL"])).toEqual([
        "ACTOR",
        "MODEL",
        "EXTRA",
      ]);
    });

    it("drops it with Actor", () => {
      expect(keepStoredExtra(["ACTOR", "EXTRA"], ["MODEL"])).toEqual(["MODEL"]);
    });

    it("stores a write that names Extra as sent, and adds nothing when none is stored", () => {
      expect(keepStoredExtra(["ACTOR"], ["EXTRA"])).toEqual(["EXTRA"]);
      expect(keepStoredExtra(["EXTRA"], ["EXTRA", "ACTOR"])).toEqual([
        "EXTRA",
        "ACTOR",
      ]);
      expect(keepStoredExtra(["ACTOR"], ["ACTOR"])).toEqual(["ACTOR"]);
    });
  });
});
