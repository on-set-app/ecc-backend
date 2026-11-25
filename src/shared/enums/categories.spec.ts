import { CATEGORY_META } from "../taxonomy/categories";
import { TalentCategoryField } from "../dto/category";
import { CreateTalentProfileInput } from "../dto/talent";
import {
  coerceTalentCategory,
  LegacyTalentCategoryValues,
  normalizeTalentCategories,
  TalentCategoryInputValues,
  TalentCategoryValues,
} from "./index";

// =============================================================================
// Production round 3 (decision 1) — VOICE_OVER is retired the same way the
// Phase 2 legacy four were: the API never emits it, and every input boundary
// still accepts it (old builds) and coerces it to ACTOR.
// =============================================================================

describe("Talent categories", () => {
  it("emits the five canonical categories and never VOICE_OVER", () => {
    expect([...TalentCategoryValues].sort()).toEqual([
      "ACTOR",
      "COMMERCIAL_TALENT",
      "CONTENT_CREATOR",
      "EXTRA",
      "MODEL",
    ]);
    expect(TalentCategoryValues).not.toContain("VOICE_OVER");
  });

  it("still accepts VOICE_OVER at input boundaries, as a legacy value", () => {
    expect(LegacyTalentCategoryValues).toContain("VOICE_OVER");
    expect(TalentCategoryInputValues).toContain("VOICE_OVER");
  });

  it("coerces VOICE_OVER to ACTOR", () => {
    expect(coerceTalentCategory("VOICE_OVER")).toBe("ACTOR");
    expect(TalentCategoryField.parse("VOICE_OVER")).toBe("ACTOR");
  });

  it("keeps the Phase 2 legacy mapping", () => {
    expect(coerceTalentCategory("DANCER")).toBe("COMMERCIAL_TALENT");
    expect(coerceTalentCategory("SINGER")).toBe("COMMERCIAL_TALENT");
    expect(coerceTalentCategory("PRESENTER")).toBe("CONTENT_CREATOR");
    expect(coerceTalentCategory("PROMOTER")).toBe("CONTENT_CREATOR");
    expect(coerceTalentCategory("NOT_A_CATEGORY")).toBeUndefined();
  });

  it("dedupes VOICE_OVER into an ACTOR already listed, keeping order", () => {
    expect(normalizeTalentCategories(["MODEL", "VOICE_OVER", "ACTOR"])).toEqual(
      ["MODEL", "ACTOR"],
    );
    expect(normalizeTalentCategories(["VOICE_OVER"])).toEqual(["ACTOR"]);
  });

  it("still saves an old build's six categories, VOICE_OVER included", () => {
    const parsed = CreateTalentProfileInput.safeParse({
      displayName: "Salma",
      dob: "1995-04-02T00:00:00.000Z",
      gender: "FEMALE",
      governorate: "Cairo",
      categories: [
        "ACTOR",
        "MODEL",
        "EXTRA",
        "CONTENT_CREATOR",
        "VOICE_OVER",
        "COMMERCIAL_TALENT",
      ],
    });
    expect(parsed.success && parsed.data.categories).toEqual([
      "ACTOR",
      "MODEL",
      "EXTRA",
      "CONTENT_CREATOR",
      "COMMERCIAL_TALENT",
    ]);
  });

  it("has display metadata for exactly the canonical categories", () => {
    expect(CATEGORY_META.map((meta) => meta.value).sort()).toEqual(
      [...TalentCategoryValues].sort(),
    );
  });
});
