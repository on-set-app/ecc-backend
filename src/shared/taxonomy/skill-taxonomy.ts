import { z } from "zod";
import {
  LEGACY_SKILL_LEVELS,
  legacySkillLevelsOf,
  SKILL_GROUPS,
  SKILL_LEVELS,
  type SkillLevelScale,
} from "./skills";

// =============================================================================
// Admin-managed skills taxonomy (production round 3, decision 4).
// -----------------------------------------------------------------------------
// The live taxonomy is database data: SkillGroup → SkillSection → Skill, edited
// from the admin back-office and read by every client from
// GET /v1/taxonomy/skills. This file is the wire contract for that read and
// for the admin CRUD under /v1/admin/skill-taxonomy/**, plus pure helpers that
// turn a taxonomy into lookups.
//
// Storage rule (unchanged since Phase 2): talent and role rows store a skill's
// `value`. `value` is permanent — admins edit `label`, never `value`. Skills
// that existed before round 3 keep their Arabic value; a skill created from
// the admin gets its normalized Arabic label as value at creation time.
//
// Archived groups and skills stay in the public read, flagged, so a stored
// pick still renders its label; pickers hide them (`pickableGroups`).
//
// `SKILL_TAXONOMY_SEED` is the frozen first version (from the static
// SKILL_GROUPS) — the seed migration inserted exactly this, and the mobile
// app bundles it as its first-launch/offline fallback. Never edit it to change
// the live taxonomy; use the admin.
// =============================================================================

export const SkillLevelScaleValues = [
  "LANG",
  "PRO",
  // Round 4 set 3 (B2): professional background and driving sections.
  "BACKGROUND",
  "LICENCE",
  // UX phase B3a: stunt qualification and accent performance sections (an
  // admin puts a section on them).
  "STUNT",
  "ACCENT",
] as const satisfies readonly SkillLevelScale[];

/**
 * Round 4 set 3: on a profile save, a pick that leaves out `level` keeps
 * its stored level only on these scales. A set-2 build drops levels on
 * scales it does not know, so without this its next save would wipe them.
 * On LANG / PRO an absent level still means "no level"; `null` clears a
 * level on every scale.
 */
export const SKILL_LEVEL_SCALES_KEPT_WHEN_OMITTED = [
  "BACKGROUND",
  "LICENCE",
  // UX phase B3a: no shipped build knows these either.
  "STUNT",
  "ACCENT",
] as const satisfies readonly SkillLevelScale[];

/**
 * Who sees a group in the pickers.
 *   ALL    — everyone
 *   ADULTS — hidden for kid-talent accounts (was `kidHide` on a group)
 *   KIDS   — shown only for kid-talent accounts (was `kidOnly`)
 */
export const SkillGroupAudienceValues = ["ALL", "ADULTS", "KIDS"] as const;
export type SkillGroupAudience = (typeof SkillGroupAudienceValues)[number];

/**
 * Group icons are SF Symbol names from this allow-list (DESIGN.md bans emoji
 * as icons). Mobile maps each to an SF Symbol on iOS and a Material icon on
 * Android; the admin shows the English label. Adding an option means adding
 * its Android mapping in the app first.
 */
export const SKILL_GROUP_ICON_OPTIONS = [
  { value: "theatermasks", label: "Theatre masks" },
  { value: "mic", label: "Microphone" },
  { value: "figure.dance", label: "Dancer" },
  { value: "soccerball", label: "Football" },
  { value: "music.note", label: "Music note" },
  { value: "car", label: "Car" },
  { value: "wrench.and.screwdriver", label: "Tools" },
  { value: "backpack", label: "School bag" },
  { value: "globe", label: "Globe" },
  { value: "figure.run", label: "Runner" },
  { value: "dumbbell", label: "Dumbbell" },
  { value: "figure.martial.arts", label: "Martial arts" },
  { value: "figure.pool.swim", label: "Swimmer" },
  { value: "guitars", label: "Guitars" },
  { value: "paintbrush", label: "Paintbrush" },
  { value: "paintpalette", label: "Palette" },
  { value: "camera", label: "Camera" },
  { value: "fork.knife", label: "Fork and knife" },
  { value: "scissors", label: "Scissors" },
  { value: "pawprint", label: "Paw print" },
  { value: "airplane", label: "Airplane" },
  { value: "bicycle", label: "Bicycle" },
  { value: "sailboat", label: "Sailboat" },
  { value: "gamecontroller", label: "Game controller" },
  { value: "book", label: "Book" },
  { value: "star", label: "Star" },
  { value: "sparkles", label: "Sparkles" },
  { value: "heart", label: "Heart" },
  { value: "person.2", label: "People" },
] as const;

export type SkillGroupIcon = (typeof SKILL_GROUP_ICON_OPTIONS)[number]["value"];

export const SkillGroupIconValues = SKILL_GROUP_ICON_OPTIONS.map(
  (option) => option.value,
) as unknown as readonly [SkillGroupIcon, ...SkillGroupIcon[]];

export function isSkillGroupIcon(value: unknown): value is SkillGroupIcon {
  return (
    typeof value === "string" &&
    (SkillGroupIconValues as readonly string[]).includes(value)
  );
}

export const SKILL_TAXONOMY_LABEL_MAX_LENGTH = 60;
/** Upper bound for any reorder list (largest sibling set). */
export const SKILL_TAXONOMY_REORDER_MAX = 500;
const ID_MAX_LENGTH = 64;

// -----------------------------------------------------------------------------
// Public read — GET /v1/taxonomy/skills
// Response header ETag: "skills-r<revision>-l<level scales tag>" (UX phase
// B3a: skillTaxonomyEtag); send If-None-Match to get 304.
// -----------------------------------------------------------------------------

export const LocalizedLabelView = z.object({ ar: z.string(), en: z.string() });
export type LocalizedLabelView = z.infer<typeof LocalizedLabelView>;

export const SkillItemView = z.object({
  id: z.string(),
  /** Permanent stored value (what talent/role rows hold). */
  value: z.string(),
  label: LocalizedLabelView,
  /** Safety-sensitive: the UI shows a warning tooltip. */
  warn: z.boolean(),
  hideForKids: z.boolean(),
  archived: z.boolean(),
});
export type SkillItemView = z.infer<typeof SkillItemView>;

export const SkillSectionView = z.object({
  id: z.string(),
  /** Null = untitled section (the group's only/first list). */
  title: LocalizedLabelView.nullable(),
  /** When set, a pick in this section may carry a level from this scale. */
  levels: z.enum(SkillLevelScaleValues).nullable(),
  skills: z.array(SkillItemView),
});
export type SkillSectionView = z.infer<typeof SkillSectionView>;

export const SkillGroupView = z.object({
  id: z.string(),
  /** Stable machine key ("perform", "sport", …). Never changes. */
  slug: z.string(),
  icon: z.string(),
  name: LocalizedLabelView,
  audience: z.enum(SkillGroupAudienceValues),
  archived: z.boolean(),
  sections: z.array(SkillSectionView),
});
export type SkillGroupView = z.infer<typeof SkillGroupView>;

/** One rung of a level scale. `value` is what a stored pick holds. */
export const SkillLevelView = z.object({
  value: z.string(),
  label: LocalizedLabelView,
});
export type SkillLevelView = z.infer<typeof SkillLevelView>;

// UX phase B3a: a stored level that left the ladder (LEGACY_SKILL_LEVELS).
// It is in `levels` too (see SkillLevelScaleView); listing it here lets a
// picker leave it out.
export const LegacySkillLevelView = SkillLevelView.extend({
  /** The rung (a `levels` value) it ranks as in filters and criteria. */
  rankAs: z.string(),
});
export type LegacySkillLevelView = z.infer<typeof LegacySkillLevelView>;

export const SkillLevelScaleView = z.object({
  key: z.enum(SkillLevelScaleValues),
  /**
   * Lowest → highest. UX phase B3a: every value the scale accepts, legacy
   * levels included, each right after the rung it ranks as. Shipped builds
   * turn a stored level missing from this list into the lowest rung on their
   * next profile save, so a legacy level must stay in it.
   */
  levels: z.array(SkillLevelView),
  // UX phase B3a: the legacy levels among `levels`, for a picker to leave
  // out. Optional, so a client that predates it ignores it.
  legacyLevels: z.array(LegacySkillLevelView).optional(),
});
export type SkillLevelScaleView = z.infer<typeof SkillLevelScaleView>;

/**
 * Every level scale as data (round 4 set 3), in SkillLevelScaleValues order,
 * built from SKILL_LEVELS: the Arabic label is the stored value itself.
 */
export const SKILL_LEVEL_SCALES: readonly SkillLevelScaleView[] =
  SkillLevelScaleValues.map((key) => {
    // UX phase B3a.
    const legacyLevels = legacySkillLevelsOf(key).map((value) => ({
      value,
      label: { ar: value, en: LEGACY_SKILL_LEVELS[value].en },
      rankAs: LEGACY_SKILL_LEVELS[value].rankAs,
    }));
    return {
      key,
      levels: SKILL_LEVELS[key].ar.flatMap((value, index) => [
        {
          value,
          label: { ar: value, en: SKILL_LEVELS[key].en[index] ?? value },
        },
        ...legacyLevels
          .filter((legacy) => legacy.rankAs === value)
          .map(({ value: legacy, label }) => ({ value: legacy, label })),
      ]),
      legacyLevels,
    };
  });

export const SkillTaxonomyView = z.object({
  /** Bumped by every admin change. 0 = the bundled seed, never served. */
  revision: z.number().int().nonnegative(),
  /** Display order. */
  groups: z.array(SkillGroupView),
  /**
   * Round 4 set 3: all four level scales with their labels, so level labels
   * are data. Static (not part of the revision); clients that predate it
   * ignore it. UX phase B3a: the ETag carries a tag of them, so a change
   * reaches every cached copy.
   */
  levelScales: z.array(SkillLevelScaleView),
});
export type SkillTaxonomyView = z.infer<typeof SkillTaxonomyView>;

/**
 * UX phase B3a: with `levelScalesTag` (a short hash of the served level
 * scales), a change to the scales also changes the tag, so a phone holding
 * the old ladders gets a 200 rather than a 304.
 */
export function skillTaxonomyEtag(
  revision: number,
  levelScalesTag?: string,
): string {
  return levelScalesTag === undefined
    ? `"skills-r${revision}"`
    : `"skills-r${revision}-l${levelScalesTag}"`;
}

// -----------------------------------------------------------------------------
// Admin — /v1/admin/skill-taxonomy/**
// Every mutation responds with the full, fresh SkillTaxonomyView (archived
// nodes included), so the admin client just replaces its copy.
//
//   GET    /v1/admin/skill-taxonomy                                → SkillTaxonomyView
//   GET    /v1/admin/skill-taxonomy/usage                          → SkillUsageResponse
//   POST   /v1/admin/skill-taxonomy/groups                         CreateSkillGroupInput
//   PATCH  /v1/admin/skill-taxonomy/groups/:groupId                UpdateSkillGroupInput
//   DELETE /v1/admin/skill-taxonomy/groups/:groupId                (only when it has no skills)
//   PUT    /v1/admin/skill-taxonomy/groups-order                   ReorderSkillTaxonomyInput
//   POST   /v1/admin/skill-taxonomy/groups/:groupId/sections       CreateSkillSectionInput
//   PATCH  /v1/admin/skill-taxonomy/sections/:sectionId            UpdateSkillSectionInput
//   DELETE /v1/admin/skill-taxonomy/sections/:sectionId            (only when empty)
//   PUT    /v1/admin/skill-taxonomy/groups/:groupId/sections-order ReorderSkillTaxonomyInput
//   POST   /v1/admin/skill-taxonomy/sections/:sectionId/skills     CreateSkillInput
//   PATCH  /v1/admin/skill-taxonomy/skills/:skillId                UpdateSkillInput
//   DELETE /v1/admin/skill-taxonomy/skills/:skillId                (only when unused)
//   PUT    /v1/admin/skill-taxonomy/sections/:sectionId/skills-order ReorderSkillTaxonomyInput
//
// Errors: 404 NOT_FOUND; 409 SKILL_TAXONOMY_DUPLICATE (params.existingSkillId),
// SKILL_IN_USE (params.talents, params.roles), SKILL_TAXONOMY_NOT_EMPTY,
// SKILL_TAXONOMY_STALE_ORDER (reorder ids are not exactly the current
// children); 400 VALIDATION_FAILED.
// -----------------------------------------------------------------------------

/** Trims and collapses inner whitespace; 1..60 chars. */
const LabelText = z
  .string()
  .transform((value) => value.trim().replace(/\s+/g, " "))
  .pipe(z.string().min(1).max(SKILL_TAXONOMY_LABEL_MAX_LENGTH));

export const LocalizedLabelInput = z.object({ ar: LabelText, en: LabelText });
export type LocalizedLabelInput = z.infer<typeof LocalizedLabelInput>;

const IdParam = z.string().trim().min(1).max(ID_MAX_LENGTH);

function hasAnyField(value: Record<string, unknown>): boolean {
  return Object.values(value).some((field) => field !== undefined);
}
const AT_LEAST_ONE_FIELD = { message: "provide at least one field to change" };

export const CreateSkillGroupInput = z.object({
  name: LocalizedLabelInput,
  icon: z.enum(SkillGroupIconValues),
  audience: z.enum(SkillGroupAudienceValues).default("ALL"),
});
export type CreateSkillGroupInput = z.infer<typeof CreateSkillGroupInput>;

export const UpdateSkillGroupInput = z
  .object({
    name: LocalizedLabelInput.optional(),
    icon: z.enum(SkillGroupIconValues).optional(),
    audience: z.enum(SkillGroupAudienceValues).optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine(hasAnyField, AT_LEAST_ONE_FIELD);
export type UpdateSkillGroupInput = z.infer<typeof UpdateSkillGroupInput>;

export const CreateSkillSectionInput = z.object({
  title: LocalizedLabelInput.nullable().default(null),
  levels: z.enum(SkillLevelScaleValues).nullable().default(null),
});
export type CreateSkillSectionInput = z.infer<typeof CreateSkillSectionInput>;

/**
 * Changing `levels` clears stored proficiency levels that are not on the new
 * scale (same transaction); the admin UI warns first using usage counts.
 */
export const UpdateSkillSectionInput = z
  .object({
    title: LocalizedLabelInput.nullable().optional(),
    levels: z.enum(SkillLevelScaleValues).nullable().optional(),
  })
  .strict()
  .refine(hasAnyField, AT_LEAST_ONE_FIELD);
export type UpdateSkillSectionInput = z.infer<typeof UpdateSkillSectionInput>;

export const CreateSkillInput = z.object({
  label: LocalizedLabelInput,
  warn: z.boolean().default(false),
  hideForKids: z.boolean().default(false),
});
export type CreateSkillInput = z.infer<typeof CreateSkillInput>;

/**
 * `sectionId` moves the skill (appended last in the target section). A move
 * into a section with a different level scale clears now-invalid stored levels.
 */
export const UpdateSkillInput = z
  .object({
    label: LocalizedLabelInput.optional(),
    warn: z.boolean().optional(),
    hideForKids: z.boolean().optional(),
    archived: z.boolean().optional(),
    sectionId: IdParam.optional(),
  })
  .strict()
  .refine(hasAnyField, AT_LEAST_ONE_FIELD);
export type UpdateSkillInput = z.infer<typeof UpdateSkillInput>;

export const ReorderSkillTaxonomyInput = z.object({
  ids: z
    .array(IdParam)
    .min(1)
    .max(SKILL_TAXONOMY_REORDER_MAX)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "ids must be unique",
    }),
});
export type ReorderSkillTaxonomyInput = z.infer<
  typeof ReorderSkillTaxonomyInput
>;

export const SkillUsageCounts = z.object({
  /** Talent profiles whose skills include the value. */
  talents: z.number().int().nonnegative(),
  /** Roles whose required or preferred skills include the value. */
  roles: z.number().int().nonnegative(),
  /** Talent picks of this skill that carry a proficiency level. */
  leveledPicks: z.number().int().nonnegative(),
});
export type SkillUsageCounts = z.infer<typeof SkillUsageCounts>;

export const SkillUsageResponse = z.object({
  /** Keyed by skill id; skills nobody uses are omitted (read as zeros). */
  bySkillId: z.record(z.string(), SkillUsageCounts),
});
export type SkillUsageResponse = z.infer<typeof SkillUsageResponse>;

// -----------------------------------------------------------------------------
// Pure helpers (every client and the backend validators use these).
// -----------------------------------------------------------------------------

export type SkillAudience = "adult" | "kid";

export interface SkillIndexEntry {
  value: string;
  label: LocalizedLabelView;
  skillId: string;
  groupId: string;
  groupSlug: string;
  groupName: LocalizedLabelView;
  sectionId: string;
  sectionTitle: LocalizedLabelView | null;
  levels: SkillLevelScale | null;
  warn: boolean;
  /** Item flag OR its group's audience is ADULTS. */
  hiddenForKids: boolean;
  /** Its group's audience is KIDS. */
  kidsOnly: boolean;
  /** Item archived OR its group archived. */
  archived: boolean;
}

/** value → entry, across every node including archived ones. */
export function buildSkillIndex(
  taxonomy: SkillTaxonomyView,
): ReadonlyMap<string, SkillIndexEntry> {
  const index = new Map<string, SkillIndexEntry>();
  for (const group of taxonomy.groups) {
    for (const section of group.sections) {
      for (const skill of section.skills) {
        index.set(skill.value, {
          value: skill.value,
          label: skill.label,
          skillId: skill.id,
          groupId: group.id,
          groupSlug: group.slug,
          groupName: group.name,
          sectionId: section.id,
          sectionTitle: section.title,
          levels: section.levels,
          warn: skill.warn,
          hiddenForKids: skill.hideForKids || group.audience === "ADULTS",
          kidsOnly: group.audience === "KIDS",
          archived: skill.archived || group.archived,
        });
      }
    }
  }
  return index;
}

/** Display label for a stored value; unknown values render as stored. */
export function skillLabelFromIndex(
  index: ReadonlyMap<string, SkillIndexEntry>,
  value: string,
  lang: "ar" | "en",
): string {
  return index.get(value)?.label[lang] ?? value;
}

/**
 * The groups a picker offers, in display order: archived groups and skills
 * dropped, audience rules applied, emptied sections and groups pruned.
 *   adult — KIDS groups drop; hide-for-kids items stay
 *   kid   — ADULTS groups and hide-for-kids items drop; KIDS groups stay
 */
export function pickableGroups(
  taxonomy: SkillTaxonomyView,
  audience: SkillAudience,
): SkillGroupView[] {
  return taxonomy.groups
    .filter((group) => !group.archived)
    .filter((group) =>
      audience === "adult"
        ? group.audience !== "KIDS"
        : group.audience !== "ADULTS",
    )
    .map((group) => ({
      ...group,
      sections: group.sections
        .map((section) => ({
          ...section,
          skills: section.skills.filter(
            (skill) =>
              !skill.archived && (audience === "adult" || !skill.hideForKids),
          ),
        }))
        .filter((section) => section.skills.length > 0),
    }))
    .filter((group) => group.sections.length > 0);
}

/** Folds a label for duplicate checks: trimmed, single-spaced, lower-case. */
export function normalizeSkillLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

// -----------------------------------------------------------------------------
// Frozen seed (revision 0) — generated once from the static SKILL_GROUPS.
// -----------------------------------------------------------------------------

/** Static group id → icon, from the app's former SkillGroupIcon map. */
const SEED_GROUP_ICONS: Readonly<Record<string, SkillGroupIcon>> = {
  perform: "theatermasks",
  talk: "mic",
  move: "figure.dance",
  sport: "soccerball",
  music: "music.note",
  drive: "car",
  work: "wrench.and.screwdriver",
  school: "backpack",
};

/**
 * Seed skills that start archived. Round 3 (decision 3) archived the two voice
 * skills, 'تعليق صوتي' and 'دبلجة'; round 4 set 3 un-archived them with their
 * values unchanged (migration 20261216100000_r4s3_talent_types), so none is
 * archived now. The round-3 skill taxonomy migration is history and keeps
 * its own copy (SKILL_TAXONOMY_MIGRATION_ARCHIVED_VALUES).
 */
export const SEED_ARCHIVED_SKILL_VALUES: readonly string[] = [];

/**
 * Better Arabic display labels for seed skills (value → label), from the
 * round 3 Egyptian Arabic review (mobile docs/i18n/skill-labels-ar.json,
 * reviewed). Values never change; only labels do.
 */
export const SEED_SKILL_LABEL_AR: Readonly<Record<string, string>> = {
  "قتال مسرحي": "قتال تمثيلي",
  "موديلنج وعروض أزياء": "موديلينج وعروض أزياء",
  جيم: "جيم ولياقة بدنية",
  سلة: "كرة سلة",
  سيرفينج: "ركوب الأمواج",
  بوكس: "ملاكمة",
  Stunts: "مشاهد أكشن خطرة",
  "سيارة أوتوماتيك": "عربية أوتوماتيك",
  "سيارة مانيوال": "عربية مانيوال",
  دراجة: "عجلة",
  "تدريب رياضي": "تدريب شخصي",
  تصوير: "تصوير فوتوغرافي",
  "لغة إشارة": "لغة الإشارة",
  "التعامل مع حيوانات": "التعامل مع الحيوانات",
  "طيران درون": "قيادة درون",
  "تمثيل مسرح مدرسي": "تمثيل في مسرح المدرسة",
  "لغة أجنبية من المدرسة": "لغة أجنبية اتعلّمتها في المدرسة",
};

/** Arabic group names from the same review, by group slug. */
export const SEED_GROUP_NAME_AR: Readonly<Record<string, string>> = {
  drive: "السواقة",
  music: "الموسيقى والعزف",
  school: "مهارات مدرسية وحسب السن",
};

/** Arabic section titles from the same review, by `slug/English title`. */
export const SEED_SECTION_TITLE_AR: Readonly<Record<string, string>> = {
  "sport/General": "رياضات عامة",
  "sport/Water": "رياضات مائية",
  "sport/Combat": "رياضات قتالية",
  "sport/Special": "رياضات متخصصة",
};

export const SKILL_TAXONOMY_SEED: SkillTaxonomyView = {
  revision: 0,
  levelScales: [...SKILL_LEVEL_SCALES],
  groups: SKILL_GROUPS.map((group) => ({
    id: `skg_${group.id}`,
    slug: group.id,
    icon: SEED_GROUP_ICONS[group.id] ?? "star",
    name: {
      ar: SEED_GROUP_NAME_AR[group.id] ?? group.name.ar,
      en: group.name.en,
    },
    audience: group.kidOnly ? "KIDS" : group.kidHide ? "ADULTS" : "ALL",
    archived: false,
    sections: group.subs.map((sub, sectionIndex) => ({
      id: `sks_${group.id}_${sectionIndex}`,
      title: sub.title
        ? {
            ar:
              SEED_SECTION_TITLE_AR[`${group.id}/${sub.title.en}`] ??
              sub.title.ar,
            en: sub.title.en,
          }
        : null,
      levels: sub.levels ?? null,
      skills: sub.items.map((item, itemIndex) => ({
        id: `sk_${group.id}_${sectionIndex}_${itemIndex}`,
        value: item.value,
        label: {
          ar: SEED_SKILL_LABEL_AR[item.value] ?? item.value,
          en: item.en,
        },
        warn: item.warn === true,
        hideForKids: item.kidHide === true,
        archived: SEED_ARCHIVED_SKILL_VALUES.includes(item.value),
      })),
    })),
  })),
};
