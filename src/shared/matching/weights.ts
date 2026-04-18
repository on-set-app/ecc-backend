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
