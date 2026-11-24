import type { Dialect, LegacyTalentCategory } from "../enums/index";

// =============================================================================
// ON-SET structured skills taxonomy (Phase 2).
// -----------------------------------------------------------------------------
// Transcribed VERBATIM from the ON-SET prototype
// (.planning/onset-analysis/dc-source.jsx: SKILL_EN, L_LANG, L_PRO, SKILLS).
// Do not re-translate or "improve" strings — the ARABIC label is the
// canonical stored value in TalentProfile.skills / Role.skillRequirements;
// English is display-only. Values already stored that are not in this
// taxonomy are the "legacy bucket": they stay valid free text and render
// as-is (skillLabel falls back to the stored string).
//
// Flags:
//   warn    — safety-sensitive skill; UI shows a warning tooltip
//   kidHide — hidden for kid-talent accounts (whole group or single item)
//   kidOnly — shown ONLY for kid-talent accounts (school group)
// =============================================================================

export type SkillLevelScale = "LANG" | "PRO";

/**
 * Level ladders. Index order is the canonical proficiency order
 * (lowest → highest); the STORED value for a chosen level is the Arabic
 * string at that index.
 */
export const SKILL_LEVELS: Record<
  SkillLevelScale,
  { ar: readonly string[]; en: readonly string[] }
> = {
  LANG: {
    ar: ["مبتدئ", "متوسط", "بطلاقة"],
    en: ["Beginner", "Intermediate", "Fluent"],
  },
  PRO: {
    ar: ["هوبي", "متقدم", "احترافي"],
    en: ["Hobby", "Advanced", "Professional"],
  },
};

export interface SkillItem {
  /** Canonical stored value (Arabic, exactly as in the prototype). */
  value: string;
  /** English display label. */
  en: string;
  warn?: true;
  kidHide?: true;
}

export interface SkillSubgroup {
  title?: { ar: string; en: string };
  /** When present, the UI offers a proficiency level from this scale. */
  levels?: SkillLevelScale;
  items: readonly SkillItem[];
}

export interface SkillGroup {
  id: string;
  icon: string;
  name: { ar: string; en: string };
  kidHide?: true;
  kidOnly?: true;
  subs: readonly SkillSubgroup[];
}

export const SKILL_GROUPS: readonly SkillGroup[] = [
  {
    id: "drive",
    icon: "🚗",
    name: { ar: "القيادة", en: "Driving" },
    kidHide: true,
    subs: [
      {
        items: [
          { value: "سيارة أوتوماتيك", en: "Automatic car" },
          { value: "سيارة مانيوال", en: "Manual car" },
          { value: "موتوسيكل", en: "Motorcycle" },
          { value: "دراجة", en: "Bicycle" },
          { value: "توك توك", en: "Tuk-tuk" },
          {
            value: "معدات ثقيلة",
            en: "Heavy machinery",
            warn: true,
            kidHide: true,
          },
        ],
      },
    ],
  },
  {
    id: "talk",
    icon: "🗣️",
    name: { ar: "الكلام واللغات", en: "Speech & languages" },
    subs: [
      {
        title: { ar: "لغات أجنبية", en: "Foreign languages" },
        levels: "LANG",
        items: [
          { value: "إنجليزي", en: "English" },
          { value: "فرنساوي", en: "French" },
          { value: "ألماني", en: "German" },
          { value: "إيطالي", en: "Italian" },
          { value: "إسباني", en: "Spanish" },
          { value: "تركي", en: "Turkish" },
        ],
      },
      {
        title: { ar: "لهجات مصرية", en: "Egyptian dialects" },
        items: [
          { value: "صعيدي", en: "Saidi" },
          { value: "إسكندراني", en: "Alexandrian" },
          { value: "بورسعيدي", en: "Port Said" },
          { value: "نوبي", en: "Nubian" },
          { value: "بدوي", en: "Bedouin" },
        ],
      },
      {
        title: { ar: "لهجات عربية", en: "Arabic dialects" },
        items: [
          { value: "خليجي", en: "Gulf" },
          { value: "شامي", en: "Levantine" },
          { value: "مغربي", en: "Maghrebi" },
          { value: "عربي فصحى سليم", en: "Modern Standard Arabic" },
        ],
      },
      {
        title: { ar: "مهارات صوتية", en: "Voice skills" },
        items: [
          { value: "تعليق صوتي", en: "Voice over" },
          { value: "دبلجة", en: "Dubbing" },
          { value: "إنشاد", en: "Religious chanting" },
          { value: "غناء", en: "Singing" },
        ],
      },
    ],
  },
  {
    id: "move",
    icon: "💃",
    name: { ar: "الحركة والرقص", en: "Movement & dance" },
    subs: [
      {
        levels: "PRO",
        items: [
          { value: "رقص شرقي", en: "Belly dance" },
          { value: "هيب هوب", en: "Hip hop" },
          { value: "رقص شعبي وفلكلور", en: "Folk dance" },
          { value: "باليه", en: "Ballet" },
          { value: "سالسا", en: "Salsa" },
          { value: "تانجو", en: "Tango" },
          { value: "جمباز", en: "Gymnastics" },
          { value: "أكروبات", en: "Acrobatics", warn: true },
          { value: "باركور", en: "Parkour", warn: true },
          { value: "مايم", en: "Mime" },
        ],
      },
    ],
  },
  {
    id: "sport",
    icon: "⚽",
    name: { ar: "الرياضة", en: "Sports" },
    subs: [
      {
        title: { ar: "عامة", en: "General" },
        levels: "PRO",
        items: [
          { value: "جيم", en: "Gym" },
          { value: "جري", en: "Running" },
          { value: "تنس", en: "Tennis" },
          { value: "سلة", en: "Basketball" },
          { value: "كرة يد", en: "Handball" },
          { value: "كورة قدم", en: "Football" },
        ],
      },
      {
        title: { ar: "مياه", en: "Water" },
        levels: "PRO",
        items: [
          { value: "سباحة", en: "Swimming" },
          { value: "غطس", en: "Diving" },
          { value: "سيرفينج", en: "Surfing" },
          { value: "جيت سكي", en: "Jet ski" },
        ],
      },
      {
        title: { ar: "قتالية", en: "Combat" },
        levels: "PRO",
        items: [
          { value: "بوكس", en: "Boxing" },
          { value: "كاراتيه", en: "Karate" },
          { value: "تايكوندو", en: "Taekwondo" },
          { value: "مبارزة", en: "Fencing" },
          { value: "جودو", en: "Judo" },
        ],
      },
      {
        title: { ar: "خاصة", en: "Special" },
        levels: "PRO",
        items: [
          { value: "ركوب خيل", en: "Horseback riding", warn: true },
          { value: "تسلق", en: "Climbing", warn: true },
          { value: "Stunts", en: "Stunts", warn: true, kidHide: true },
        ],
      },
    ],
  },
  {
    id: "music",
    icon: "🎵",
    name: { ar: "العزف والموسيقى", en: "Music" },
    subs: [
      {
        levels: "PRO",
        items: [
          { value: "جيتار", en: "Guitar" },
          { value: "بيانو", en: "Piano" },
          { value: "عود", en: "Oud" },
          { value: "كمان", en: "Violin" },
          { value: "طبلة", en: "Tabla" },
          { value: "درامز", en: "Drums" },
          { value: "ناي", en: "Ney flute" },
          { value: "أكورديون", en: "Accordion" },
          { value: "بيت بوكس", en: "Beatbox" },
        ],
      },
    ],
  },
  {
    id: "work",
    icon: "🔧",
    name: { ar: "مهارات عملية ومهنية", en: "Practical & professional" },
    subs: [
      {
        items: [
          { value: "طبخ", en: "Cooking" },
          { value: "حلاقة", en: "Barbering" },
          { value: "خياطة", en: "Sewing" },
          { value: "نجارة", en: "Carpentry" },
          { value: "ميكانيكا", en: "Mechanics" },
          { value: "كهرباء", en: "Electrical work" },
          { value: "تمريض", en: "Nursing" },
          { value: "مكياج", en: "Make-up" },
          { value: "تدريب رياضي", en: "Personal training" },
          { value: "لغة إشارة", en: "Sign language" },
          { value: "التعامل مع حيوانات", en: "Animal handling" },
          {
            value: "طيران درون",
            en: "Drone piloting",
            warn: true,
            kidHide: true,
          },
        ],
      },
    ],
  },
  {
    id: "school",
    icon: "🎒",
    name: { ar: "مهارات عمرية ومدرسية", en: "School & age skills" },
    kidOnly: true,
    subs: [
      {
        items: [
          { value: "إلقاء شعر", en: "Poetry recital" },
          { value: "تمثيل مسرح مدرسي", en: "School theatre" },
          { value: "حفظ قرآن", en: "Quran memorisation" },
          { value: "لغة أجنبية من المدرسة", en: "School foreign language" },
        ],
      },
    ],
  },
];

/** Flat canonical (Arabic) value list across every group/subgroup. */
export const ALL_SKILL_VALUES: readonly string[] = SKILL_GROUPS.flatMap(
  (group) => group.subs.flatMap((sub) => sub.items.map((item) => item.value)),
);

const SKILL_EN_BY_VALUE: ReadonlyMap<string, string> = new Map(
  SKILL_GROUPS.flatMap((group) =>
    group.subs.flatMap((sub) =>
      sub.items.map((item) => [item.value, item.en] as const),
    ),
  ),
);

export function isKnownSkill(value: string): boolean {
  return SKILL_EN_BY_VALUE.has(value);
}

/**
 * Display label for a stored skill value. Unknown (legacy-bucket) values
 * render as stored, in either language — never throw on old data.
 */
export function skillLabel(value: string, lang: "ar" | "en"): string {
  if (lang === "ar") return value;
  return SKILL_EN_BY_VALUE.get(value) ?? value;
}

export interface SkillMeta {
  groupId: string;
  /** Present when the skill's subgroup offers a proficiency level. */
  levels?: SkillLevelScale;
  warn: boolean;
  kidHide: boolean;
  kidOnly: boolean;
}

const SKILL_META_BY_VALUE: ReadonlyMap<string, SkillMeta> = (() => {
  const map = new Map<string, SkillMeta>();
  for (const group of SKILL_GROUPS) {
    for (const sub of group.subs) {
      for (const item of sub.items) {
        map.set(item.value, {
          groupId: group.id,
          levels: sub.levels,
          warn: item.warn === true,
          kidHide: group.kidHide === true || item.kidHide === true,
          kidOnly: group.kidOnly === true,
        });
      }
    }
  }
  return map;
})();

/**
 * Per-skill metadata for validation + UI (level scale, warn tooltip, kid
 * visibility). Undefined for legacy-bucket values — callers treat those as
 * unleveled free text.
 */
export function skillMeta(value: string): SkillMeta | undefined {
  return SKILL_META_BY_VALUE.get(value);
}

/**
 * Skill tag appended by the Phase 2 migration to preserve a talent's
 * pre-ON-SET category identity when their category is remapped
 * (locked decision 2026-08-02). 'غناء' is a canonical taxonomy item;
 * 'رقص' and 'تقديم' live in the legacy bucket by design.
 */
export const LEGACY_CATEGORY_SKILL_TAGS = {
  DANCER: "رقص",
  SINGER: "غناء",
  PRESENTER: "تقديم",
  PROMOTER: "تقديم",
} as const satisfies Record<LegacyTalentCategory, string>;

/**
 * Production round 2 (decision 12): the dialect "skills" the talk group used
 * to list, and the Dialect each became. Migration
 * 20261124121100_dialect_skills_to_dialects moved stored picks (talent skills
 * and skillsDetailed, role required/preferred skills) into the dialects arrays
 * with exactly this map. A role already holding the 5-dialect maximum kept
 * the values that did not fit as skill text, so clients may still meet one.
 */
export const LEGACY_DIALECT_SKILL_VALUES = {
  صعيدي: "SAIDI",
  إسكندراني: "ALEXANDRIAN",
  بورسعيدي: "CANAL",
  نوبي: "NUBIAN",
  بدوي: "BEDOUIN",
  خليجي: "KHALEEJI",
  شامي: "LEVANTINE",
  مغربي: "MAGHREBI",
  "عربي فصحى سليم": "MSA",
} as const satisfies Record<string, Dialect>;
