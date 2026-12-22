import type { TalentProfile } from "@prisma/client";

import {
  CATEGORY_TAB,
  type ProfileTab,
  type TalentCategory,
  type TalentSearchMissing,
  type TalentSearchSort,
} from "@shared";

import type { SearchOrder, TalentSearchCriteria } from "./search-sql";

// =============================================================================
// Talent search phase: a request's order, and what a "maybe" row is missing.
// =============================================================================

/**
 * The order a search request asks for.
 *   * no sort: the order the search always had. Talent ready for the tab of
 *     a picked type come first (B4; with several types, any of their tabs),
 *     then last active, then id.
 *   * BEST_FIT: ready first as above, or ready for any tab when no type is
 *     picked, then completeness, then last active, then id.
 *   * RECENT: last active, then id.
 * includeMaybe puts every exact match before every "maybe", each part in
 * that order.
 */
export function searchOrderOf(query: {
  readonly category?: readonly TalentCategory[];
  readonly sort?: TalentSearchSort;
  readonly includeMaybe?: true;
}): SearchOrder {
  const tabs: ProfileTab[] = [];
  for (const category of query.category ?? []) {
    const tab = CATEGORY_TAB[category];
    if (tab && !tabs.includes(tab)) tabs.push(tab);
  }
  const sort = query.sort ?? "DEFAULT";
  const readyTabs =
    sort === "RECENT"
      ? null
      : sort === "BEST_FIT" && !query.category?.length
        ? ("ANY" as const)
        : tabs.length > 0
          ? tabs
          : null;
  return { sort, maybe: query.includeMaybe === true, readyTabs };
}

/**
 * The filtered details a maybe row left blank, in
 * TalentSearchMissingValues order (search-sql.ts's blank sides).
 */
export function missingDetails(
  talent: Pick<
    TalentProfile,
    "heightCm" | "build" | "hairColor" | "availabilityStatus" | "availableFrom"
  >,
  criteria: TalentSearchCriteria,
): TalentSearchMissing[] {
  const out: TalentSearchMissing[] = [];
  const height = criteria.height ?? {};
  if (
    (height.min !== undefined || height.max !== undefined) &&
    talent.heightCm === null
  ) {
    out.push("HEIGHT");
  }
  if (criteria.builds?.length && talent.build === null) out.push("BUILD");
  if (criteria.hairColors?.length && talent.hairColor === null) {
    out.push("HAIR_COLOR");
  }
  if (
    criteria.freeFrom &&
    talent.availabilityStatus === "LIMITED" &&
    talent.availableFrom === null
  ) {
    out.push("FREE_FROM");
  }
  return out;
}
