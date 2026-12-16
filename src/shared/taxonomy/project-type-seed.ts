import type { ProjectType } from "../enums/index";

import type { ProjectTypeTaxonomyView } from "./project-types";

// =============================================================================
// Project types: the bundled first copy and the old → new map (round 4 set 3).
// -----------------------------------------------------------------------------
// PROVISIONAL. The real list (8 groups / 51 types, contract §3) is in the
// owner's notes, which the backend cannot read yet. Until it arrives this
// file holds the 8 old ProjectType values as types of one group: each key
// equals the old value and is its own legacyType, so LEGACY_PROJECT_TYPE_MAP
// is the identity and no project changes meaning. Production deploy waits
// for the real content (SET3-BACKEND-ANSWERS.md, Part 3).
//
// The content PR replaces THIS FILE ONLY on the shared side: the seed with
// the 51 types and the map with each old value's closest new key. The
// invariant (tested in project-types.spec.ts) must keep holding: for every
// old value t, the type LEGACY_PROJECT_TYPE_MAP[t] names has legacyType t,
// so a set-2 build reads back the type it wrote. The database gets the same
// content from a content import migration (docs/round-4/
// PROJECT-TYPE-IMPORT.md); a unit test keeps these two constants equal to
// the latest import, or to the frozen provisional list until there is one.
//
// Mobile bundles PROJECT_TYPE_TAXONOMY_SEED as its first-launch/offline copy
// (revision 0, never served). Never edit it to change the live list; use the
// admin.
// =============================================================================

/** Slug of the provisional group that holds the 8 old values. */
export const PROVISIONAL_PROJECT_TYPE_GROUP_SLUG = "general";

interface SeedType {
  readonly key: ProjectType;
  readonly en: string;
  readonly ar: string;
}

/** The 8 old values in enum order, with their display labels. */
const PROVISIONAL_TYPES: readonly SeedType[] = [
  { key: "FILM", en: "Feature film", ar: "فيلم سينمائي" },
  { key: "TV", en: "TV", ar: "تلفزيون" },
  { key: "COMMERCIAL", en: "Commercial", ar: "إعلان" },
  { key: "SOCIAL", en: "Social media", ar: "سوشيال ميديا" },
  { key: "EVENT", en: "Event", ar: "إيفنت" },
  { key: "MUSIC_VIDEO", en: "Music video", ar: "فيديو كليب" },
  { key: "WEB", en: "Web series", ar: "ويب سيريز" },
  { key: "SHORT_FILM", en: "Short film", ar: "فيلم قصير" },
];

export const PROJECT_TYPE_TAXONOMY_SEED: ProjectTypeTaxonomyView = {
  revision: 0,
  groups: [
    {
      id: `ptg_${PROVISIONAL_PROJECT_TYPE_GROUP_SLUG}`,
      slug: PROVISIONAL_PROJECT_TYPE_GROUP_SLUG,
      name: { ar: "أنواع المشاريع", en: "Project types" },
      archived: false,
      types: PROVISIONAL_TYPES.map((type) => ({
        id: `pt_${type.key.toLowerCase()}`,
        key: type.key,
        label: { ar: type.ar, en: type.en },
        archived: false,
        legacyType: type.key,
      })),
    },
  ],
};

/**
 * Old ProjectType value → the new key a set-2 build's `type` stands for.
 * Existing projects were migrated by it, and a legacy `type` sent on create
 * or update is stored as this key.
 */
export const LEGACY_PROJECT_TYPE_MAP: Readonly<Record<ProjectType, string>> = {
  FILM: "FILM",
  TV: "TV",
  COMMERCIAL: "COMMERCIAL",
  SOCIAL: "SOCIAL",
  EVENT: "EVENT",
  MUSIC_VIDEO: "MUSIC_VIDEO",
  WEB: "WEB",
  SHORT_FILM: "SHORT_FILM",
};
