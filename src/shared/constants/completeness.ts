// =============================================================================
// Completeness v2 (ON-SET Phase 4) — stable missing-item keys emitted on
// TalentPublicView.missingItems. The server computes WHICH items are
// missing; clients localize each key ("You're missing a 3/4 shot…").
// Weights and predicates live in the backend helper
// (modules/talent/helpers/completeness.ts); the keys are shared so the
// mobile string table stays in lockstep with the API vocabulary.
// =============================================================================

export const MISSING_ITEM_KEYS = [
  'headshot',
  'full_body',
  'profile_shot',
  'three_quarter',
  'digitals',
  'showreel',
  'bio',
  'skills',
  'attributes',
  'primary_photo',
  'voice_sample',
  'social_links',
  'languages',
  'height',
  'categories',
  'display_name',
] as const satisfies readonly string[];
export type MissingItemKey = (typeof MISSING_ITEM_KEYS)[number];

// Recommendation % (share of ratings scoring ≥4) stays null below this
// sample size — one 5-star review must not render "100% recommended".
export const RATING_RECOMMEND_MIN_COUNT = 3;
export const RATING_RECOMMEND_THRESHOLD = 4;
