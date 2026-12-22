import {
  ANY_MODELING_CATEGORY,
  designTalentTypeOf,
  MODELING_TALENT_CATEGORIES,
  TalentCategoryValues,
  type TalentCategory,
} from "../enums";

// =============================================================================
// Category matching (round 4 set 3, contract §1.2; the five types,
// decision 2026-12-22) — the ONE rule for "does this role (or filter) fit
// this talent's types?". Used by match scoring, the talent discover filter,
// producer talent search, ROLE_MATCHED fan-out and saved-search alerts;
// mobile ports it for its match hints.
// -----------------------------------------------------------------------------
// Two values match when they read as the same one of the five
// (DESIGN_TALENT_TYPE_OF):
//   - MODEL and the four modeling kinds all read as MODEL, so every modeling
//     value matches every other one. The kind is a detail, not a gate.
//   - EXTRA reads as ACTOR, so an Extra role reaches Actor talents and an
//     Actor role reaches talents still stored as Extra.
//   - Every other type matches only itself.
// A value outside the canonical list (a legacy value) matches only itself.
// The pairwise rule is symmetric, so it does not matter which side is the
// role and which the talent — `matchingCategories` relies on that.
// =============================================================================

const MODELING_KINDS: ReadonlySet<TalentCategory> = new Set(
  MODELING_TALENT_CATEGORIES,
);

/** True for MODEL and the four modeling kinds. */
export function isModelingCategory(category: TalentCategory): boolean {
  return category === ANY_MODELING_CATEGORY || MODELING_KINDS.has(category);
}

/** What a value is compared as: its five-type reading, else itself. */
function readAs(category: TalentCategory): string {
  return designTalentTypeOf(category) ?? category;
}

/** Does one role-side value match one talent-side value? */
function categoryPairMatches(
  roleCategory: TalentCategory,
  talentCategory: TalentCategory,
): boolean {
  return readAs(roleCategory) === readAs(talentCategory);
}

/**
 * Does a role (or filter) carrying `roleCats` fit a talent holding
 * `talentCats`? True when any pair matches under the rule above.
 */
export function categoriesMatch(
  roleCats: readonly TalentCategory[],
  talentCats: readonly TalentCategory[],
): boolean {
  return roleCats.some((roleCategory) =>
    talentCats.some((talentCategory) =>
      categoryPairMatches(roleCategory, talentCategory),
    ),
  );
}

/**
 * Every value that matches at least one of `categories`, deduped, in input
 * order (each value first, then the values it matches in list order): the
 * set a database filter needs (Prisma `hasSome`) so a query finds exactly
 * the rows `categoriesMatch` accepts.
 *   - MODEL or any kind → that value, then MODEL and the four kinds
 *   - ACTOR or EXTRA    → that value, then ACTOR and EXTRA
 *   - anything else     → itself
 */
export function matchingCategories(
  categories: readonly TalentCategory[],
): TalentCategory[] {
  const out: TalentCategory[] = [];
  const add = (value: TalentCategory) => {
    if (!out.includes(value)) out.push(value);
  };
  for (const category of categories) {
    add(category);
    for (const value of TalentCategoryValues) {
      if (categoryPairMatches(category, value)) add(value);
    }
  }
  return out;
}
