import type { ProjectType, ProjectTypeTaxonomyView } from "@shared";

// =============================================================================
// FROZEN: the provisional project type list exactly as migration
// 20261216110000_project_types seeds it (the 8 old values in one group, the
// identity map). The shared PROJECT_TYPE_TAXONOMY_SEED / LEGACY_PROJECT_TYPE_MAP
// start out equal to these, but the content PR replaces them; this copy stays
// so that migration keeps matching its generator. Never edit it: later
// content goes through a content import (docs/round-4/PROJECT-TYPE-IMPORT.md).
// =============================================================================

const GROUP_SLUG = "general";

const TYPES: readonly { key: ProjectType; en: string; ar: string }[] = [
  { key: "FILM", en: "Feature film", ar: "فيلم سينمائي" },
  { key: "TV", en: "TV", ar: "تلفزيون" },
  { key: "COMMERCIAL", en: "Commercial", ar: "إعلان" },
  { key: "SOCIAL", en: "Social media", ar: "سوشيال ميديا" },
  { key: "EVENT", en: "Event", ar: "إيفنت" },
  { key: "MUSIC_VIDEO", en: "Music video", ar: "فيديو كليب" },
  { key: "WEB", en: "Web series", ar: "ويب سيريز" },
  { key: "SHORT_FILM", en: "Short film", ar: "فيلم قصير" },
];

export const PROVISIONAL_PROJECT_TYPE_SEED: ProjectTypeTaxonomyView = {
  revision: 0,
  groups: [
    {
      id: `ptg_${GROUP_SLUG}`,
      slug: GROUP_SLUG,
      name: { ar: "أنواع المشاريع", en: "Project types" },
      archived: false,
      types: TYPES.map((type) => ({
        id: `pt_${type.key.toLowerCase()}`,
        key: type.key,
        label: { ar: type.ar, en: type.en },
        archived: false,
        legacyType: type.key,
      })),
    },
  ],
};

export const PROVISIONAL_LEGACY_PROJECT_TYPE_MAP: Readonly<
  Record<ProjectType, string>
> = Object.fromEntries(TYPES.map((type) => [type.key, type.key])) as Record<
  ProjectType,
  string
>;
