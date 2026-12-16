import {
  ANY_MODELING_CATEGORY,
  MODELING_TALENT_CATEGORIES,
  type TalentCategory,
} from "../enums";

// =============================================================================
// Category matching (round 4 set 3, contract §1.2) — the ONE rule for "does
// this role (or filter) fit this talent's types?". Used by match scoring, the
// talent discover filter, producer talent search, ROLE_MATCHED fan-out and
// saved-search alerts; mobile ports it for its match hints.
// -----------------------------------------------------------------------------
// The modeling family is MODEL plus the four kinds (MODELING_TALENT_CATEGORIES).
//   - MODEL on a role or filter means "any modeling type": it matches a talent
//     holding MODEL or any kind.
//   - A specific kind on a role or filter matches a talent holding that kind,
//     or MODEL (a talent who has not answered the "which kind?" prompt yet
//     keeps matching).
//   - Two different kinds never match each other; every other type matches
//     only itself.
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

/** Does one role-side value match one talent-side value? */
function categoryPairMatches(
  roleCategory: TalentCategory,
  talentCategory: TalentCategory,
): boolean {
  if (roleCategory === talentCategory) return true;
  const eitherIsAny =
    roleCategory === ANY_MODELING_CATEGORY ||
    talentCategory === ANY_MODELING_CATEGORY;
  return (
    eitherIsAny &&
    isModelingCategory(roleCategory) &&
    isModelingCategory(talentCategory)
  );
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
 * order: the set a database filter needs (Prisma `hasSome`) so a query finds
 * exactly the rows `categoriesMatch` accepts.
 *   - MODEL         → MODEL and the four kinds
 *   - FASHION_MODEL → FASHION_MODEL and MODEL (likewise each kind)
 *   - anything else → itself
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
    if (category === ANY_MODELING_CATEGORY) {
      MODELING_TALENT_CATEGORIES.forEach(add);
    } else if (MODELING_KINDS.has(category)) {
      add(ANY_MODELING_CATEGORY);
    }
  }
  return out;
}
