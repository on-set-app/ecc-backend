import { MATCH_TIER_GOOD, MATCH_TIER_STRONG } from "../constants/discovery";

import {
  SKILL_LEVEL_CRITERIA,
  SkillLevelCriterionValues,
  type SkillLevelCriteria,
} from "../dto/skill-level-criteria";
import {
  roleGenderTakes,
  type BodyBuild,
  type ClothingSize,
  type Dialect,
  type EyeColor,
  type HairColor,
  type ProfileTab,
  type StoredGender,
  type TalentCategory,
} from "../enums";
import { skillLevelRank } from "../taxonomy/skills";

import { categoriesMatch } from "./categories-match";
import { notReadyForRole } from "./readiness";

// =============================================================================
// Role-fit scoring (ON-SET Phase 7) — "how well does this role fit me?"
// -----------------------------------------------------------------------------
// This is the TALENT-side model: one talent, many roles. Every facet below
// therefore varies per role. That is the whole requirement — a facet that is
// constant across the feed cannot change the order of anything, it can only
// inflate the number.
//
// ⚠️ Do not confuse this with `MatchingWeights` in ./weights.ts. That is the
// PRODUCER-side model — one role, many talents — and four of its six inputs
// (verification, completeness, activity, ratings) are properties of the
// talent alone. Scoring a talent's own feed with it would add the same
// constant to all 200 rows: a fully-verified, complete, active, well-rated
// talent would see "92% match" on every role in the app, including the ones
// they are plainly wrong for. Phase 9's PREFERRED-skills ranking boost is
// where those weights belong.
//
// ⚠️ PAYMENT IS NOT AN INPUT HERE AND NEVER WILL BE.
// `RoleMatchInput` deliberately has no payStatus and no payAmountEgp field,
// so wiring payment into the ranking would require widening a type in this
// file — which is the point. Ordering the feed by what a role pays would
// mean the platform sells position to whoever pays most, which is precisely
// the dynamic the ON-SET redesign exists to avoid. A talent FILTERING for
// paid work is a different thing entirely: that is their preference, applied
// after the fact, and it lives in DiscoverRolesQuery.
// =============================================================================

/**
 * Weights sum to exactly 1.00. They are the relative importance of each
 * facet *when the role specifies it* — see `scoreRoleForTalent` for why an
 * unspecified facet is dropped rather than scored.
 *
 * Production round 2 (decision 14) added height and weight at 0.04 each. The
 * 0.08 they needed came from the facets with the most headroom — category
 * 0.30 → 0.28, skills 0.20 → 0.18, location 0.12 → 0.10, dialect 0.08 →
 * 0.06 — while gender and age stay at 0.15: each alone still outweighs the
 * two look facets together, so a brief's who-and-how-old keeps deciding the
 * tier and a few centimetres only fine-tune it.
 *
 * UX phase B3a added skillLevel (0.04, from skills 0.18 → 0.14: the same
 * question, how well the talent covers the asked skills) and appearance
 * (0.02, from height and weight 0.04 → 0.03 each: the look facets keep
 * 0.08 between them). A role that sets neither of the new criteria scores
 * exactly as before unless it asks for skills, height or weight.
 */
export const RoleMatchWeights = {
  category: 0.28,
  skills: 0.14,
  gender: 0.15,
  age: 0.15,
  location: 0.1,
  dialect: 0.06,
  height: 0.03,
  weight: 0.03,
  // UX phase B3a.
  skillLevel: 0.04,
  appearance: 0.02,
} as const;

export type RoleMatchFacet = keyof typeof RoleMatchWeights;

/** The role side of the pair. Note what is absent — see the header. */
export interface RoleMatchInput {
  readonly categories: readonly TalentCategory[];
  readonly requiredSkills: readonly string[];
  // UX phase B3a: as stored (either gender list).
  readonly gender: StoredGender | null;
  readonly ageMin: number | null;
  readonly ageMax: number | null;
  readonly dialects: readonly Dialect[];
  readonly governorate: string;
  // Production round 2 (decision 14): optional look ranges, each side open.
  readonly heightMinCm: number | null;
  readonly heightMaxCm: number | null;
  readonly weightMinKg: number | null;
  readonly weightMaxKg: number | null;
  // UX phase B3a: look criteria (null or absent = any) and level criteria
  // ("at least" that rung). Optional so older callers keep compiling.
  readonly eyeColor?: EyeColor | null;
  readonly hairColor?: HairColor | null;
  readonly build?: BodyBuild | null;
  readonly clothingSize?: ClothingSize | null;
  readonly skillLevels?: SkillLevelCriteria;
}

/** The talent side of the pair. Fixed across one feed request. */
export interface TalentMatchInput {
  readonly categories: readonly TalentCategory[];
  readonly skills: readonly string[];
  // UX phase B3a: as stored (either gender list).
  readonly gender: StoredGender;
  readonly dialects: readonly Dialect[];
  readonly governorate: string;
  readonly age: number | null;
  /**
   * Talent profile phase (B3): the ages the talent can play, both or
   * neither. When set, the age facet compares this range with the role's and
   * `age` is not read. Left null for a minor, whose playing age is never
   * honoured. Optional so older callers keep compiling.
   */
  readonly playingAgeMin?: number | null;
  readonly playingAgeMax?: number | null;
  /** Null when the talent never gave one — the facet then says nothing. */
  readonly heightCm: number | null;
  readonly weightKg: number | null;
  /**
   * Talent profile phase (B4): the tabs the talent is ready for (the stored
   * TalentProfile.readyTabs), for the not-ready cap. Undefined means unknown
   * and never caps.
   */
  readonly readyTabs?: readonly ProfileTab[];
  // UX phase B3a: the talent's look values (null = never given, not
  // scored) and the stored levels of their skill picks.
  readonly eyeColor?: EyeColor | null;
  readonly hairColor?: HairColor | null;
  readonly build?: BodyBuild | null;
  readonly clothingSize?: ClothingSize | null;
  readonly skillLevels?: readonly string[];
}

/**
 * `null` means "the role does not constrain this facet" — not "zero".
 */
type FacetScore = number | null;

function scoreCategory(
  role: RoleMatchInput,
  talent: TalentMatchInput,
): FacetScore {
  // Role.category is NOT NULL in the schema and categories[] is backfilled
  // from it, so this facet is never null. That guarantee is what keeps the
  // denominator in scoreRoleForTalent from ever reaching zero. Round 4 set 3:
  // the shared rule, so a MODEL role fits every modeling kind.
  return categoriesMatch(role.categories, talent.categories) ? 1 : 0;
}

function scoreSkills(
  role: RoleMatchInput,
  talent: TalentMatchInput,
): FacetScore {
  if (role.requiredSkills.length === 0) return null;
  const have = new Set(talent.skills);
  const hits = role.requiredSkills.filter((s) => have.has(s)).length;
  // Partial credit: matching 2 of 3 required skills is meaningfully better
  // than matching 0, and a binary facet would flatten that distinction.
  return hits / role.requiredSkills.length;
}

function scoreGender(
  role: RoleMatchInput,
  talent: TalentMatchInput,
): FacetScore {
  if (role.gender === null) return null;
  // UX phase B3a: compared on the list shipped builds know (roleGenderTakes).
  return roleGenderTakes(role.gender, talent.gender) ? 1 : 0;
}

function scoreAge(role: RoleMatchInput, talent: TalentMatchInput): FacetScore {
  const fits = roleAgeFits(role, talent);
  if (fits === null) return null;
  return fits ? 1 : 0;
}

/**
 * Does the talent fit the role's age range? Null when there is nothing to
 * compare: the role sets no age, or the talent has neither a playing age nor
 * a usable age.
 *
 * B3: a talent with a playing age fits when the two ranges overlap, bounds
 * inclusive, an open role end unbounded. Without one, the real age must sit
 * inside the role's range, as before. Callers pass no playing age for a
 * minor.
 */
export function roleAgeFits(
  role: Pick<RoleMatchInput, "ageMin" | "ageMax">,
  talent: Pick<TalentMatchInput, "age" | "playingAgeMin" | "playingAgeMax">,
): boolean | null {
  if (role.ageMin === null && role.ageMax === null) return null;
  const playMin = talent.playingAgeMin ?? null;
  const playMax = talent.playingAgeMax ?? null;
  // Both or neither (a CHECK in the schema); half a range is treated as none.
  if (playMin !== null && playMax !== null) {
    const reachesMin = role.ageMin === null || playMax >= role.ageMin;
    const reachesMax = role.ageMax === null || playMin <= role.ageMax;
    return reachesMin && reachesMax;
  }
  // A talent with no usable date of birth is not penalised for the gap —
  // the facet simply has nothing to say about them.
  if (talent.age === null) return null;
  const aboveMin = role.ageMin === null || talent.age >= role.ageMin;
  const belowMax = role.ageMax === null || talent.age <= role.ageMax;
  return aboveMin && belowMax;
}

/**
 * Decision 14: one rule for both look facets, the same as age. No range on
 * the role → not scored. No value on the talent → not scored either: a
 * blank comp-card field is a gap in our data, not a mismatch, and a talent
 * must never lose ranking for leaving an optional field empty. Bounds are
 * inclusive and either side may be open.
 */
function scoreRange(
  min: number | null,
  max: number | null,
  value: number | null,
): FacetScore {
  if (min === null && max === null) return null;
  if (value === null) return null;
  const aboveMin = min === null || value >= min;
  const belowMax = max === null || value <= max;
  return aboveMin && belowMax ? 1 : 0;
}

function scoreHeight(
  role: RoleMatchInput,
  talent: TalentMatchInput,
): FacetScore {
  return scoreRange(role.heightMinCm, role.heightMaxCm, talent.heightCm);
}

function scoreWeight(
  role: RoleMatchInput,
  talent: TalentMatchInput,
): FacetScore {
  return scoreRange(role.weightMinKg, role.weightMaxKg, talent.weightKg);
}

function scoreLocation(
  role: RoleMatchInput,
  talent: TalentMatchInput,
): FacetScore {
  // Always specified — a project always carries a governorate.
  return role.governorate === talent.governorate ? 1 : 0;
}

function scoreDialect(
  role: RoleMatchInput,
  talent: TalentMatchInput,
): FacetScore {
  if (role.dialects.length === 0) return null;
  return intersects(role.dialects, talent.dialects) ? 1 : 0;
}

const APPEARANCE_KEYS = [
  "eyeColor",
  "hairColor",
  "build",
  "clothingSize",
] as const;

/**
 * UX phase B3a: the share of the role's look criteria the talent matches.
 * A criterion the role leaves open is not scored, and neither is one the
 * talent never answered (decision 14's rule: a blank is a gap in our data,
 * not a mismatch).
 */
function scoreAppearance(
  role: RoleMatchInput,
  talent: TalentMatchInput,
): FacetScore {
  let compared = 0;
  let hits = 0;
  for (const key of APPEARANCE_KEYS) {
    const want = role[key] ?? null;
    const have = talent[key] ?? null;
    if (want === null || have === null) continue;
    compared += 1;
    if (want === have) hits += 1;
  }
  return compared === 0 ? null : hits / compared;
}

/**
 * UX phase B3a: the share of the role's level criteria the talent meets. A
 * criterion is met by any skill pick on its scale at that rung or higher (a
 * legacy level by the rung it ranks as). A talent with no pick on the scale
 * does not meet it: the skill is missing, not unanswered.
 */
function scoreSkillLevel(
  role: RoleMatchInput,
  talent: TalentMatchInput,
): FacetScore {
  const asked = SkillLevelCriterionValues.flatMap((criterion) => {
    const min = role.skillLevels?.[criterion] ?? null;
    return min === null
      ? []
      : [{ scale: SKILL_LEVEL_CRITERIA[criterion], min }];
  });
  if (asked.length === 0) return null;
  const have = talent.skillLevels ?? [];
  const met = asked.filter(({ scale, min }) => {
    const floor = skillLevelRank(scale, min);
    return (
      floor !== null &&
      have.some((level) => (skillLevelRank(scale, level) ?? -1) >= floor)
    );
  }).length;
  return met / asked.length;
}

const FACET_SCORERS: Record<
  RoleMatchFacet,
  (role: RoleMatchInput, talent: TalentMatchInput) => FacetScore
> = {
  category: scoreCategory,
  skills: scoreSkills,
  gender: scoreGender,
  age: scoreAge,
  location: scoreLocation,
  dialect: scoreDialect,
  height: scoreHeight,
  weight: scoreWeight,
  skillLevel: scoreSkillLevel,
  appearance: scoreAppearance,
};

/**
 * Weighted mean over the facets the role actually specifies, as an integer
 * percentage 0–100.
 *
 * The denominator is the sum of the weights of the **non-null** facets, not
 * a fixed 1.00. Both alternatives are wrong:
 *
 *   - Awarding full credit for an unspecified facet makes a vague role
 *     everyone's perfect match. A brief that says nothing would outrank a
 *     brief that describes the talent exactly.
 *   - Awarding zero penalises the talent for the producer's omission.
 *
 * Dropping the facet says the only honest thing: we do not know, so we do
 * not count it.
 */
export function scoreRoleForTalent(
  role: RoleMatchInput,
  talent: TalentMatchInput,
): number {
  let weighted = 0;
  let denominator = 0;
  for (const facet of Object.keys(FACET_SCORERS) as RoleMatchFacet[]) {
    const score = FACET_SCORERS[facet](role, talent);
    if (score === null) continue;
    const weight = RoleMatchWeights[facet];
    weighted += weight * score;
    denominator += weight;
  }
  // Unreachable while the category facet stays non-null, but a silent NaN
  // leaking into a sort comparator is not a failure mode worth risking.
  if (denominator === 0) return 0;
  const pct = Math.round((weighted / denominator) * 100);
  // QA 2026-11-02: gender is advisory — a mismatched talent may still
  // apply — but "Strong match" on a role written for the other gender is a
  // promise the platform cannot keep. Cap it just under the Strong tier.
  if (scoreGender(role, talent) === 0) {
    return Math.min(pct, GENDER_MISMATCH_MAX_PCT);
  }
  // Talent profile phase (B4): the same cap for a talent who holds the
  // role's tab(s) but is ready for none of them. Advisory like gender: it
  // ranks, it never blocks applying.
  if (notReadyForRole(role.categories, talent.categories, talent.readyTabs)) {
    return Math.min(pct, NOT_READY_MAX_PCT);
  }
  return pct;
}

/** The best a gender-mismatched role can score: one point under Strong. */
export const GENDER_MISMATCH_MAX_PCT = MATCH_TIER_STRONG - 1;

/** B4: the best a role scores for a talent not ready for its tab. */
export const NOT_READY_MAX_PCT = MATCH_TIER_STRONG - 1;

export type MatchTier = "STRONG" | "GOOD" | "NONE";

/** Tier for a score. `null` (no talent profile) is not a weak match — it is no match data. */
export function matchTier(matchPct: number | null): MatchTier {
  if (matchPct === null) return "NONE";
  if (matchPct >= MATCH_TIER_STRONG) return "STRONG";
  if (matchPct >= MATCH_TIER_GOOD) return "GOOD";
  return "NONE";
}

/** Years elapsed since `dob`, or null when there is no usable date. */
export function ageFromDob(
  dob: Date | null | undefined,
  now: Date,
): number | null {
  if (!dob) return null;
  const time = dob.getTime();
  if (Number.isNaN(time)) return null;
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const monthDelta = now.getUTCMonth() - dob.getUTCMonth();
  if (
    monthDelta < 0 ||
    (monthDelta === 0 && now.getUTCDate() < dob.getUTCDate())
  ) {
    age -= 1;
  }
  return age >= 0 ? age : null;
}

function intersects<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const set = new Set<T>(b);
  return a.some((item) => set.has(item));
}
