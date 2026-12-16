import type { MissingItemKey } from "@shared";

// =============================================================================
// Completeness v2 (ON-SET Phase 4) — weighted comp-card completeness.
// -----------------------------------------------------------------------------
// Returns BOTH the 0–100 score (stored on TalentProfile.completeness by the
// talent/media write paths) and the ordered missingItems keys (computed at
// read time by the mapper and emitted on TalentPublicView). Weights and
// predicates are pinned in the Phase 4 plan §2.4 — the item keys are the
// shared MISSING_ITEM_KEYS vocabulary so mobile localization stays in
// lockstep with the API.
// =============================================================================

/**
 * Structural subset of TalentProfile (also satisfiable by the create-input
 * shape before a row exists). socialLinks is a jsonb column, so it arrives
 * untyped — only its array length is read.
 */
export interface CompletenessProfileInput {
  readonly displayName?: string | null;
  readonly bio?: string | null;
  readonly categories?: readonly string[] | null;
  readonly skills?: readonly string[] | null;
  readonly languages?: readonly string[] | null;
  readonly heightCm?: number | null;
  readonly socialLinks?: unknown;
  // The 18 G2 hub attribute fields (fears/lookChanges are NOT counted).
  readonly skinTone?: string | null;
  readonly clothingSize?: string | null;
  readonly shoeSizeEu?: number | null;
  readonly hairColor?: string | null;
  readonly hairTexture?: string | null;
  readonly hairLength?: string | null;
  readonly eyeColor?: string | null;
  readonly travelReadiness?: string | null;
  readonly eyewear?: string | null;
  readonly bloodType?: string | null;
  readonly maritalStatus?: string | null;
  readonly educationLevel?: string | null;
  readonly allergies?: string | null;
  readonly scars?: string | null;
  readonly hasTattoo?: boolean | null;
  readonly hasBraces?: boolean | null;
  readonly isUnionMember?: boolean | null;
  readonly hasPassport?: boolean | null;
}

/**
 * Structural subset of MediaAsset. Callers may pass raw rows including
 * soft-deleted ones — the helper filters deletedAt itself so every call
 * site shares one definition of "active".
 */
export interface CompletenessMediaInput {
  readonly kind: string;
  readonly shotType?: string | null;
  readonly isPrimary: boolean;
  readonly isShowreel: boolean;
  readonly deletedAt: Date | null;
}

export interface CompletenessResult {
  readonly score: number;
  readonly missingItems: MissingItemKey[];
}

// The 18 G2 hub fields counted toward the `attributes` item. A boolean
// false is a real answer ("no tattoo") — only null/undefined is unfilled.
const ATTRIBUTE_FIELDS = [
  "skinTone",
  "clothingSize",
  "shoeSizeEu",
  "hairColor",
  "hairTexture",
  "hairLength",
  "eyeColor",
  "travelReadiness",
  "eyewear",
  "bloodType",
  "maritalStatus",
  "educationLevel",
  "allergies",
  "scars",
  "hasTattoo",
  "hasBraces",
  "isUnionMember",
  "hasPassport",
] as const satisfies readonly (keyof CompletenessProfileInput)[];

/** `attributes` counts filled once at least this many of the 18 are set. */
const ATTRIBUTES_FILLED_MIN = 8;

/**
 * The `skills` item: filled from this many skills. Exported for the skills
 * content import, which lowers the stored score of a talent whose merged
 * skills drop below it (src/modules/skill-taxonomy/import/).
 */
export const COMPLETENESS_SKILLS_MIN = 3;
export const COMPLETENESS_SKILLS_WEIGHT = 10;

interface CompletenessItem {
  readonly key: MissingItemKey;
  readonly weight: number;
  readonly filled: (
    profile: CompletenessProfileInput,
    activeMedia: readonly CompletenessMediaInput[],
  ) => boolean;
}

function hasActiveImageShot(
  media: readonly CompletenessMediaInput[],
  shotType: string,
): boolean {
  return media.some((m) => m.kind === "IMAGE" && m.shotType === shotType);
}

function attributesFilledCount(profile: CompletenessProfileInput): number {
  return ATTRIBUTE_FIELDS.reduce(
    (count, field) => (profile[field] != null ? count + 1 : count),
    0,
  );
}

// Plan §2.4 table — order matters: missingItems ties (equal weight) break
// by this table order. Weights sum to exactly 100. Production round 3
// retired the 5-point voice_sample item; the showreel inherited its weight,
// so media items keep their 45-point share of the score (migration
// 20261124150000_retire_voice_over rescored every stored profile).
const ITEMS: readonly CompletenessItem[] = [
  {
    key: "display_name",
    weight: 5,
    filled: (p) => !!p.displayName && p.displayName.trim().length >= 2,
  },
  { key: "bio", weight: 10, filled: (p) => !!p.bio && p.bio.trim().length > 0 },
  {
    key: "categories",
    weight: 5,
    filled: (p) => (p.categories?.length ?? 0) > 0,
  },
  {
    key: "skills",
    weight: COMPLETENESS_SKILLS_WEIGHT,
    filled: (p) => (p.skills?.length ?? 0) >= COMPLETENESS_SKILLS_MIN,
  },
  {
    key: "languages",
    weight: 5,
    filled: (p) => (p.languages?.length ?? 0) > 0,
  },
  {
    key: "height",
    weight: 5,
    filled: (p) => typeof p.heightCm === "number" && p.heightCm > 0,
  },
  {
    key: "headshot",
    weight: 10,
    filled: (_, m) => hasActiveImageShot(m, "HEADSHOT"),
  },
  {
    key: "full_body",
    weight: 5,
    filled: (_, m) => hasActiveImageShot(m, "FULL_BODY"),
  },
  {
    key: "profile_shot",
    weight: 5,
    filled: (_, m) => hasActiveImageShot(m, "PROFILE"),
  },
  {
    key: "three_quarter",
    weight: 5,
    filled: (_, m) => hasActiveImageShot(m, "THREE_QUARTER"),
  },
  {
    key: "digitals",
    weight: 5,
    filled: (_, m) => hasActiveImageShot(m, "DIGITALS"),
  },
  {
    key: "showreel",
    weight: 10,
    filled: (_, m) => m.some((a) => a.kind === "VIDEO" && a.isShowreel),
  },
  {
    key: "primary_photo",
    weight: 5,
    filled: (_, m) => m.some((a) => a.kind === "IMAGE" && a.isPrimary),
  },
  {
    key: "social_links",
    weight: 5,
    filled: (p) => Array.isArray(p.socialLinks) && p.socialLinks.length > 0,
  },
  {
    key: "attributes",
    weight: 10,
    filled: (p) => attributesFilledCount(p) >= ATTRIBUTES_FILLED_MIN,
  },
];

export function computeCompleteness(
  profile: CompletenessProfileInput,
  media: readonly CompletenessMediaInput[],
): CompletenessResult {
  const activeMedia = media.filter((m) => m.deletedAt === null);
  const missing = ITEMS.filter((item) => !item.filled(profile, activeMedia));
  const missingWeight = missing.reduce((sum, item) => sum + item.weight, 0);
  // Weight desc; Array.prototype.sort is stable, so equal weights keep
  // the §2.4 table order.
  const missingItems = [...missing]
    .sort((a, b) => b.weight - a.weight)
    .map((item) => item.key);
  const score = Math.min(100, Math.max(0, 100 - missingWeight));
  return { score, missingItems };
}
