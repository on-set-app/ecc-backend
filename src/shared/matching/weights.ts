// =============================================================================
// PRODUCER-side matching: one role, many talents. Ranks who to show a
// producer for a given role.
// -----------------------------------------------------------------------------
// ⚠️ These weights do NOT belong on the talent's discover feed. Four of the
// six inputs below — verification, completeness, activity, ratings — are
// properties of the talent alone, so on a feed where the talent is fixed and
// the roles vary they are a constant 70% of every score. Constants cannot
// rank. The talent-side model lives in ./role-match.ts.
//
// Still unwired as of Phase 7. Phase 9's PREFERRED-skills ranking boost on
// the producer's applicant list is the intended consumer.
// =============================================================================
export const MatchingWeights = {
  verification: 0.25,
  completeness: 0.2,
  skillsMatch: 0.2,
  activity: 0.15,
  ratings: 0.1,
  distance: 0.1,
} as const;

export const MatchingThresholds = {
  minCompletenessToApply: 60,
  maxDistanceKm: 200,
  activity: {
    recentDays: 7,
    mediumDays: 14,
    staleDays: 30,
  },
  minRatingsForSignal: 3,
  maxSearchPages: 10,
  searchPageSize: 20,
} as const;

export type MatchingWeightKey = keyof typeof MatchingWeights;
