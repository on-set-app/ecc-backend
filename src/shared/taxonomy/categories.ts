import type { TalentCategory } from "../enums/index";

// =============================================================================
// ON-SET category metadata (Phase 2).
// -----------------------------------------------------------------------------
// Display metadata for the six canonical categories, transcribed from the
// ON-SET prototype's CATS array (.planning/onset-analysis/dc-source.jsx).
// Array order is the prototype's card order (c1..c6) — the Phase 3 category
// picker and any category chip row must render in THIS order, not enum
// order. iconPath is a 24x24 stroke SVG path from the prototype.
// =============================================================================

export interface CategoryMeta {
  value: TalentCategory;
  iconPath: string;
  label: { ar: string; en: string };
  blurb: { ar: string; en: string };
}

export const CATEGORY_META: readonly CategoryMeta[] = [
  {
    value: "COMMERCIAL_TALENT",
    iconPath: "m3 11 18-5v12L3 14v-3zM11.6 16.8a3 3 0 1 1-5.8-1.6",
    label: { ar: "وجه إعلاني", en: "Commercial Talent" },
    blurb: {
      ar: "إعلانات للتلفزيون والأونلاين",
      en: "TV and online commercials",
    },
  },
  {
    value: "ACTOR",
    iconPath:
      "M7 3v18M17 3v18M3 7.5h4M3 12h18M3 16.5h4M17 7.5h4M17 16.5h4M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
    label: { ar: "ممثل", en: "Actor" },
    blurb: {
      ar: "دراما وسينما ومسرح واسكتشات",
      en: "Drama, cinema, theatre, sketches",
    },
  },
  {
    value: "MODEL",
    iconPath:
      "M14.5 4h-5L7.9 6H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-3.9zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    label: { ar: "موديل", en: "Model" },
    blurb: {
      ar: "فاشون وتصوير منتجات وكتالوجات",
      en: "Fashion, products, catalogue",
    },
  },
  {
    value: "CONTENT_CREATOR",
    iconPath:
      "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2",
    label: { ar: "صانع محتوى / UGC", en: "Content Creator / UGC" },
    blurb: {
      ar: "محتوى سوشيال ميديا بالكلام قدّام الكاميرا",
      en: "Social content — talks to camera",
    },
  },
  {
    value: "VOICE_OVER",
    iconPath:
      "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3",
    label: { ar: "تعليق صوتي", en: "Voice Talent" },
    blurb: { ar: "تعليق صوتي ودبلجة", en: "Voice over and dubbing" },
  },
  {
    value: "EXTRA",
    iconPath:
      "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
    label: { ar: "كومبارس", en: "Extra / Background" },
    blurb: {
      ar: "ظهور في الخلفية ومشاهد المجاميع",
      en: "Background and crowd scenes",
    },
  },
];

const META_BY_VALUE: ReadonlyMap<TalentCategory, CategoryMeta> = new Map(
  CATEGORY_META.map((meta) => [meta.value, meta]),
);

export function categoryMeta(value: TalentCategory): CategoryMeta | undefined {
  return META_BY_VALUE.get(value);
}

/** Display label; falls back to the wire value for safety on unknowns. */
export function categoryLabel(
  value: TalentCategory,
  lang: "ar" | "en",
): string {
  return META_BY_VALUE.get(value)?.label[lang] ?? value;
}
