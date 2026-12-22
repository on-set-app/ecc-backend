import {
  AvailabilityStatusValues,
  BrandCategoryValues,
  LegacyTalentCategoryValues,
  ProfileTabValues,
  ShotTypeValues,
  TalentCategoryValues,
} from "../enums";
import {
  BRAND_CATEGORY_LABELS,
  CATEGORY_TAB,
  NOT_OPEN_TO_CHIP_LABELS_EN,
  NOT_OPEN_TO_CHIPS,
  READINESS_ITEMS,
  talentTabs,
} from "./profile";

// Talent profile phase: the shared vocabulary (contract "Shared vocabulary").
describe("profile vocabulary — enums", () => {
  it("lists the tabs in picker and tab order", () => {
    expect(ProfileTabValues).toEqual(["ACTING", "COMMERCIAL", "MODELING"]);
  });

  // UX phase B3a: BUSY and NOT_LOOKING became input-only legacy values.
  it("lists the availability statuses", () => {
    expect(AvailabilityStatusValues).toEqual([
      "OPEN",
      "LIMITED",
      "NOT_AVAILABLE",
    ]);
  });

  it("appends NATURAL to the shot types, keeping the old order", () => {
    expect(ShotTypeValues).toEqual([
      "HEADSHOT",
      "FULL_BODY",
      "PROFILE",
      "THREE_QUARTER",
      "DIGITALS",
      "OTHER",
      "NATURAL",
    ]);
  });

  it("lists the brand categories", () => {
    expect(BrandCategoryValues).toEqual([
      "FOOD_DRINKS",
      "TELECOM",
      "BANKING",
      "CARS",
      "BEAUTY",
      "FASHION",
      "TECH",
      "OTHER",
    ]);
  });
});

describe("CATEGORY_TAB / talentTabs", () => {
  it("maps the acting, commercial and modeling categories", () => {
    expect(CATEGORY_TAB).toEqual({
      ACTOR: "ACTING",
      EXTRA: "ACTING",
      COMMERCIAL_TALENT: "COMMERCIAL",
      MODEL: "MODELING",
      FASHION_MODEL: "MODELING",
      BEAUTY_MODEL: "MODELING",
      FITNESS_MODEL: "MODELING",
      PARTS_MODEL: "MODELING",
    });
  });

  it("gives every other category no tab", () => {
    const withTab = new Set(Object.keys(CATEGORY_TAB));
    const without = TalentCategoryValues.filter((c) => !withTab.has(c));
    expect(without.sort()).toEqual(["CONTENT_CREATOR", "VOICE_OVER"]);
    for (const category of [...without, ...LegacyTalentCategoryValues]) {
      expect(talentTabs([category])).toEqual([]);
    }
  });

  it("returns the distinct tabs in tab order, whatever the category order", () => {
    expect(
      talentTabs(["FASHION_MODEL", "EXTRA", "PARTS_MODEL", "ACTOR"]),
    ).toEqual(["ACTING", "MODELING"]);
    expect(
      talentTabs(["MODEL", "COMMERCIAL_TALENT", "CONTENT_CREATOR", "ACTOR"]),
    ).toEqual(["ACTING", "COMMERCIAL", "MODELING"]);
  });

  it("returns no tabs for no categories or unknown values", () => {
    expect(talentTabs([])).toEqual([]);
    expect(talentTabs(["NOPE", "toString", "__proto__"])).toEqual([]);
  });
});

describe("BRAND_CATEGORY_LABELS", () => {
  it("labels every brand category in English and Arabic", () => {
    expect(Object.keys(BRAND_CATEGORY_LABELS).sort()).toEqual(
      [...BrandCategoryValues].sort(),
    );
    for (const value of BrandCategoryValues) {
      expect(BRAND_CATEGORY_LABELS[value].en.length).toBeGreaterThan(0);
      expect(BRAND_CATEGORY_LABELS[value].ar.length).toBeGreaterThan(0);
    }
    expect(BRAND_CATEGORY_LABELS.FOOD_DRINKS).toEqual({
      en: "Food & drinks",
      ar: "أكل ومشروبات",
    });
    expect(BRAND_CATEGORY_LABELS.OTHER).toEqual({
      en: "Other",
      ar: "حاجة تانية",
    });
  });
});

describe("NOT_OPEN_TO_CHIPS", () => {
  it("stores the six canonical Arabic values, each with an EN label", () => {
    expect(NOT_OPEN_TO_CHIPS).toEqual([
      "إعلانات كحوليات",
      "مايوه",
      "مشاهد تدخين",
      "مشاهد قبلات",
      "محتوى ديني",
      "محتوى سياسي",
    ]);
    expect(NOT_OPEN_TO_CHIPS.map((c) => NOT_OPEN_TO_CHIP_LABELS_EN[c])).toEqual(
      [
        "Alcohol ads",
        "Swimwear",
        "Smoking scenes",
        "Kissing scenes",
        "Religious content",
        "Political content",
      ],
    );
  });
});

describe("READINESS_ITEMS", () => {
  it("has the four item keys per tab, for every tab", () => {
    expect(Object.keys(READINESS_ITEMS)).toEqual([...ProfileTabValues]);
    expect(READINESS_ITEMS).toEqual({
      ACTING: ["playing_age", "showreel", "credit", "training"],
      COMMERCIAL: [
        "natural_photos",
        "look_changes",
        "recent_brands",
        "not_open_to",
      ],
      MODELING: ["model_kind", "sizes", "digitals", "measurements"],
    });
  });
});
