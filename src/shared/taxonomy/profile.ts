import type { BrandCategory, ProfileTab, TalentCategory } from "../enums/index";
import { ProfileTabValues } from "../enums/index";

// =============================================================================
// Talent profile phase — shared vocabulary (contract "Shared vocabulary").
// -----------------------------------------------------------------------------
// Profile tabs per category, the recent-brand category labels, the "not open
// to" chips and the readiness item keys. The values are stable wire
// identifiers; the apps own the rest of the copy.
// =============================================================================

/**
 * The tab each category opens. Categories without an entry (CONTENT_CREATOR,
 * VOICE_OVER, and the legacy DANCER / SINGER / PRESENTER / PROMOTER values,
 * which are not TalentCategory values at all) open no tab.
 */
export const CATEGORY_TAB: Readonly<
  Partial<Record<TalentCategory, ProfileTab>>
> = {
  ACTOR: "ACTING",
  EXTRA: "ACTING",
  COMMERCIAL_TALENT: "COMMERCIAL",
  MODEL: "MODELING",
  FASHION_MODEL: "MODELING",
  BEAUTY_MODEL: "MODELING",
  FITNESS_MODEL: "MODELING",
  PARTS_MODEL: "MODELING",
};

/**
 * The distinct tabs a talent's categories open, in tab order
 * (ProfileTabValues). Takes plain strings so a stored row can be passed as
 * is: anything that is not a key of CATEGORY_TAB opens no tab.
 */
export function talentTabs(categories: readonly string[]): ProfileTab[] {
  const open = new Set<ProfileTab>();
  for (const category of categories) {
    if (!Object.prototype.hasOwnProperty.call(CATEGORY_TAB, category)) continue;
    const tab = CATEGORY_TAB[category as TalentCategory];
    if (tab) open.add(tab);
  }
  return ProfileTabValues.filter((tab) => open.has(tab));
}

export const BRAND_CATEGORY_LABELS: Readonly<
  Record<BrandCategory, { en: string; ar: string }>
> = {
  FOOD_DRINKS: { en: "Food & drinks", ar: "أكل ومشروبات" },
  TELECOM: { en: "Telecom", ar: "اتصالات" },
  BANKING: { en: "Banking", ar: "بنوك" },
  CARS: { en: "Cars", ar: "عربيات" },
  BEAUTY: { en: "Beauty", ar: "تجميل" },
  FASHION: { en: "Fashion", ar: "موضة" },
  TECH: { en: "Tech", ar: "تكنولوجيا" },
  OTHER: { en: "Other", ar: "حاجة تانية" },
};

/**
 * What a talent will not do (TalentProfile.notOpenTo). Stored as the
 * canonical Arabic values, like the fears / look-change chips
 * (taxonomy/attributes.ts); the EN labels are display mappings.
 */
export const NOT_OPEN_TO_CHIPS = [
  "إعلانات كحوليات",
  "مايوه",
  "مشاهد تدخين",
  "مشاهد قبلات",
  "محتوى ديني",
  "محتوى سياسي",
] as const;
export type NotOpenToChip = (typeof NOT_OPEN_TO_CHIPS)[number];

export const NOT_OPEN_TO_CHIP_LABELS_EN: Readonly<
  Record<NotOpenToChip, string>
> = {
  "إعلانات كحوليات": "Alcohol ads",
  مايوه: "Swimwear",
  "مشاهد تدخين": "Smoking scenes",
  "مشاهد قبلات": "Kissing scenes",
  "محتوى ديني": "Religious content",
  "محتوى سياسي": "Political content",
};

/**
 * Readiness item keys per tab, in display order. Vocabulary only: the server
 * computes which are done.
 */
export const READINESS_ITEMS = {
  ACTING: ["playing_age", "showreel", "credit", "training"],
  COMMERCIAL: [
    "natural_photos",
    "look_changes",
    "recent_brands",
    "not_open_to",
  ],
  MODELING: ["model_kind", "sizes", "digitals", "measurements"],
} as const satisfies Record<ProfileTab, readonly string[]>;
export type ReadinessItemKey = (typeof READINESS_ITEMS)[ProfileTab][number];
