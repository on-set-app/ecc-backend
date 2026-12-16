import type { TalentCategory } from "../enums/index";

// =============================================================================
// ON-SET category metadata (Phase 2; round 4 set 3).
// -----------------------------------------------------------------------------
// Display metadata for the canonical categories. Array order is the picker
// order (shared/enums TalentCategoryValues) — the category picker and any
// category chip row must render in THIS order, not enum order. MODEL is last
// and is never offered in a new picker (PICKABLE_TALENT_CATEGORIES): it is
// the transitional "modeling, kind not said yet" value old builds still send,
// labelled for the roles, saved searches and profiles that hold it. Its
// blurb says the kind is still open.
//
// iconPath is a 24x24 stroke SVG path, a fallback only: the apps own the
// picker art. ACTOR, COMMERCIAL_TALENT, CONTENT_CREATOR, EXTRA and MODEL (a
// camera) come from the ON-SET prototype's CATS array
// (.planning/onset-analysis/dc-source.jsx); VOICE_OVER keeps its round-3
// microphone; the four modeling kinds have their own marks.
// =============================================================================

export interface CategoryMeta {
  value: TalentCategory;
  iconPath: string;
  label: { ar: string; en: string };
  blurb: { ar: string; en: string };
}

export const CATEGORY_META: readonly CategoryMeta[] = [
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
    value: "COMMERCIAL_TALENT",
    iconPath: "m3 11 18-5v12L3 14v-3zM11.6 16.8a3 3 0 1 1-5.8-1.6",
    label: { ar: "وجه إعلاني", en: "Commercial Talent" },
    blurb: {
      ar: "إعلانات للتلفزيون والأونلاين",
      en: "TV and online commercials",
    },
  },
  {
    value: "FASHION_MODEL",
    // A shirt.
    iconPath:
      "M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z",
    label: {
      ar: "موديل فاشون / إديتوريال",
      en: "Fashion / Editorial Modeling",
    },
    blurb: {
      ar: "عروض أزياء ولوك بوك وجلسات تصوير",
      en: "Runway, lookbooks, editorial shoots",
    },
  },
  {
    value: "BEAUTY_MODEL",
    // Sparkles.
    iconPath:
      "m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3zM5 3v4M3 5h4M19 17v4M17 19h4",
    label: { ar: "موديل بيوتي", en: "Beauty Modeling" },
    blurb: {
      ar: "سكين كير وميك أب وشعر",
      en: "Skincare, makeup and hair",
    },
  },
  {
    value: "FITNESS_MODEL",
    // A dumbbell.
    iconPath:
      "m6.5 6.5 11 11M21 21l-1-1M3 3l1 1M18 22l4-4M2 6l4-4M3 10l7-7M14 21l7-7",
    label: { ar: "موديل فيتنس / رياضة", en: "Fitness / Sports Modeling" },
    blurb: {
      ar: "لبس رياضي وجيم وإعلانات رياضية",
      en: "Sportswear, gyms, active campaigns",
    },
  },
  {
    value: "PARTS_MODEL",
    // An open hand.
    iconPath:
      "M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-6-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15",
    label: { ar: "موديل أجزاء", en: "Parts Modeling" },
    blurb: {
      ar: "لقطات قريبة للإيدين والرجلين والشعر",
      en: "Hands, feet, hair close-ups",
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
    label: { ar: "أداء صوتي", en: "Voice acting" },
    blurb: { ar: "تعليق صوتي ودبلجة", en: "Voice-over and dubbing" },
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
  {
    value: "MODEL",
    iconPath:
      "M14.5 4h-5L7.9 6H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-3.9zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    label: { ar: "موديل (أي نوع)", en: "Modeling (any type)" },
    blurb: {
      ar: "موديل، النوع لسه متحددش",
      en: "Modeling, kind not chosen yet",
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
