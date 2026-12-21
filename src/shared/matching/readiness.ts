import {
  MODELING_TALENT_CATEGORIES,
  ProfileTabValues,
  type ProfileTab,
  type TalentCategory,
} from "../enums/index";
import {
  CATEGORY_TAB,
  READINESS_ITEMS,
  talentTabs,
  type ReadinessItemKey,
} from "../taxonomy/profile";

import { categoriesMatch } from "./categories-match";

// =============================================================================
// Talent profile phase (B4) — readiness per profile tab.
// -----------------------------------------------------------------------------
// A tab (talentTabs of the talent's categories) is ready when every item in
// READINESS_ITEMS[tab] is done:
//   ACTING      playing age set · an active showreel · at least one credit
//               (external, or an On-Set credit from a COMPLETED booking) ·
//               at least one training entry
//   COMMERCIAL  3+ active NATURAL photos · the look-changes, recent-brands
//               and not-open-to sections each saved once ([] counts: "none")
//   MODELING    a specific model kind (MODEL alone is not one) · clothing
//               size and shoe size · 4 active DIGITALS photos · chest, waist
//               and hips
// The server computes it (the owner's `readiness`, the stored readyTabs
// behind `tabReady` and ranking); the apps use the same function and keys to
// render the checklist. Readiness ranks; it never blocks applying or inviting.
// =============================================================================

/** Active NATURAL photos a Commercial tab needs. */
export const READINESS_NATURAL_PHOTOS_MIN = 3;
/** Active DIGITALS photos a Modeling tab needs: every DIGITALS slot. */
export const READINESS_DIGITALS_MIN = 4;

/**
 * The sections whose answer can be "none". A list cannot tell "none" from
 * "never asked", so the profile write stamps the section (sectionsSavedAt)
 * whenever it carries the key, even [] or an unchanged value.
 */
export const READINESS_SECTION_KEYS = [
  "lookChanges",
  "recentBrands",
  "notOpenTo",
] as const;
export type ReadinessSectionKey = (typeof READINESS_SECTION_KEYS)[number];

/** ISO time each section was last saved; a missing key was never saved. */
export type SectionsSavedAt = Partial<Record<ReadinessSectionKey, string>>;

export interface ReadinessInput {
  /** Canonical categories; anything without a tab is ignored. */
  readonly categories: readonly string[];
  readonly playingAgeMin: number | null;
  readonly playingAgeMax: number | null;
  /** A live VIDEO flagged as the showreel. */
  readonly hasShowreel: boolean;
  /** External credits plus On-Set credits (COMPLETED bookings). */
  readonly creditCount: number;
  readonly trainingCount: number;
  /** Live IMAGE assets with shotType NATURAL. */
  readonly naturalPhotoCount: number;
  readonly sectionsSavedAt: SectionsSavedAt;
  readonly clothingSize: string | null;
  readonly shoeSizeEu: number | null;
  /** Live IMAGE assets with shotType DIGITALS. */
  readonly digitalsPhotoCount: number;
  readonly chestCm: number | null;
  readonly waistCm: number | null;
  readonly hipsCm: number | null;
}

export interface ReadinessItem {
  readonly key: ReadinessItemKey;
  readonly done: boolean;
}

export interface TabReadiness {
  readonly tab: ProfileTab;
  readonly ready: boolean;
  readonly done: number;
  readonly total: number;
  readonly items: ReadinessItem[];
}

const SPECIFIC_MODEL_KINDS: ReadonlySet<string> = new Set(
  MODELING_TALENT_CATEGORIES,
);

const saved = (stamp: string | undefined): boolean =>
  typeof stamp === "string" && stamp.length > 0;

const ITEM_DONE: Record<ReadinessItemKey, (input: ReadinessInput) => boolean> =
  {
    playing_age: (i) => i.playingAgeMin != null && i.playingAgeMax != null,
    showreel: (i) => i.hasShowreel,
    credit: (i) => i.creditCount >= 1,
    training: (i) => i.trainingCount >= 1,
    natural_photos: (i) => i.naturalPhotoCount >= READINESS_NATURAL_PHOTOS_MIN,
    look_changes: (i) => saved(i.sectionsSavedAt.lookChanges),
    recent_brands: (i) => saved(i.sectionsSavedAt.recentBrands),
    not_open_to: (i) => saved(i.sectionsSavedAt.notOpenTo),
    model_kind: (i) => i.categories.some((c) => SPECIFIC_MODEL_KINDS.has(c)),
    sizes: (i) => i.clothingSize != null && i.shoeSizeEu != null,
    digitals: (i) => i.digitalsPhotoCount >= READINESS_DIGITALS_MIN,
    measurements: (i) =>
      i.chestCm != null && i.waistCm != null && i.hipsCm != null,
  };

/** Readiness of each of the talent's tabs, in tab order. */
export function computeReadiness(input: ReadinessInput): TabReadiness[] {
  return talentTabs(input.categories).map((tab) => {
    const items = READINESS_ITEMS[tab].map((key) => ({
      key,
      done: ITEM_DONE[key](input),
    }));
    const done = items.filter((item) => item.done).length;
    return {
      tab,
      ready: done === items.length,
      done,
      total: items.length,
      items,
    };
  });
}

/** The ready tabs, in tab order: what TalentProfile.readyTabs stores. */
export function readyTabsOf(readiness: readonly TabReadiness[]): ProfileTab[] {
  return readiness.filter((tab) => tab.ready).map((tab) => tab.tab);
}

/**
 * `tabReady` on producer-facing payloads: one key per tab the talent's
 * categories open (no other keys), true when the stored ready tabs hold it.
 * A row read without readyTabs counts as ready for nothing.
 */
export function tabReadyOf(
  categories: readonly string[],
  readyTabs: readonly string[] | null | undefined,
): Partial<Record<ProfileTab, boolean>> {
  const ready = new Set(readyTabs ?? []);
  const out: Partial<Record<ProfileTab, boolean>> = {};
  for (const tab of talentTabs(categories)) out[tab] = ready.has(tab);
  return out;
}

/**
 * The talent's tabs that a role (or filter) carrying `roleCategories`
 * reaches: the tab of every talent category the shared categoriesMatch rule
 * pairs with a role category, so a MODEL role reaches a FASHION_MODEL
 * talent's Modeling tab. Two matching categories always share a tab, and a
 * category without a tab adds nothing. In tab order.
 */
export function roleMatchedTabs(
  roleCategories: readonly TalentCategory[],
  talentCategories: readonly TalentCategory[],
): ProfileTab[] {
  const reached = new Set<ProfileTab>();
  for (const category of talentCategories) {
    const tab = CATEGORY_TAB[category];
    if (tab && categoriesMatch(roleCategories, [category])) reached.add(tab);
  }
  return ProfileTabValues.filter((tab) => reached.has(tab));
}

/**
 * True when the role reaches at least one of the talent's tabs and the
 * talent is ready for none of them. A role whose categories open no tab, or
 * reach none the talent holds, is never "not ready". `readyTabs` undefined
 * means readiness is unknown: never "not ready" either.
 */
export function notReadyForRole(
  roleCategories: readonly TalentCategory[],
  talentCategories: readonly TalentCategory[],
  readyTabs: readonly ProfileTab[] | undefined,
): boolean {
  if (readyTabs === undefined) return false;
  const tabs = roleMatchedTabs(roleCategories, talentCategories);
  return tabs.length > 0 && !tabs.some((tab) => readyTabs.includes(tab));
}
