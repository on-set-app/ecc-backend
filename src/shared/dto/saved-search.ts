import { z } from "zod";

import {
  DiscoverRolesQueryFields,
  refineOneProjectTypeFilter,
} from "./discovery";

// =============================================================================
// Saved searches — ON-SET 2 (T-04 Searches, T-05 Save this search).
// -----------------------------------------------------------------------------
// A talent names a role-feed query and picks how often to hear about roles
// that went live for it.
//
//   GET    /v1/talents/me/saved-searches            newest first
//   POST   /v1/talents/me/saved-searches            { name, filters, frequency? }
//   PATCH  /v1/talents/me/saved-searches/:id        { name?, frequency? }
//   DELETE /v1/talents/me/saved-searches/:id        204
//   POST   /v1/talents/me/saved-searches/:id/seen   newMatchCount = 0
//
// `filters` is immutable: a different query is a different search.
// =============================================================================

/** Longest search name, after trimming. */
export const SAVED_SEARCH_NAME_MAX = 60;

/** Searches one talent may keep (409 SAVED_SEARCH_LIMIT). */
export const SAVED_SEARCHES_MAX_PER_TALENT = 20;

export const SavedSearchFrequencyValues = ["INSTANT", "DAILY", "OFF"] as const;
export type SavedSearchFrequency = (typeof SavedSearchFrequencyValues)[number];

export const SavedSearchFrequencies = {
  Instant: "INSTANT",
  Daily: "DAILY",
  Off: "OFF",
} as const satisfies Record<string, SavedSearchFrequency>;

/**
 * The feed's facets, picked from THE schema the feed query uses, so a saved
 * search can only ever hold a query the feed itself would accept. No sort,
 * cursor or limit: those are how a page is read, not what is being looked
 * for. Strict, so a client cannot park arbitrary JSON in the column.
 */
export const SavedSearchFilters = DiscoverRolesQueryFields.pick({
  category: true,
  gender: true,
  governorate: true,
  q: true,
  payStatus: true,
  projectType: true,
  // Round 4 set 3. Stored searches with a legacy projectType keep it.
  projectTypeKey: true,
  projectTypeGroup: true,
})
  .strict()
  .superRefine(refineOneProjectTypeFilter);
export type SavedSearchFilters = z.infer<typeof SavedSearchFilters>;

const SavedSearchName = z.string().trim().min(1).max(SAVED_SEARCH_NAME_MAX);
const SavedSearchFrequencyField = z.enum(SavedSearchFrequencyValues);

export const CreateSavedSearchInput = z.object({
  name: SavedSearchName,
  filters: SavedSearchFilters,
  // T-05 AC: the default is Daily.
  frequency: SavedSearchFrequencyField.default(SavedSearchFrequencies.Daily),
});
export type CreateSavedSearchInput = z.infer<typeof CreateSavedSearchInput>;

/** Strict: sending `filters` is a 400, not a silent no-op. */
export const UpdateSavedSearchInput = z
  .object({
    name: SavedSearchName.optional(),
    frequency: SavedSearchFrequencyField.optional(),
  })
  .strict()
  .refine((v) => v.name !== undefined || v.frequency !== undefined, {
    message: "Nothing to update",
  });
export type UpdateSavedSearchInput = z.infer<typeof UpdateSavedSearchInput>;

export const SavedSearchView = z.object({
  id: z.string(),
  name: z.string(),
  filters: SavedSearchFilters,
  frequency: SavedSearchFrequencyField,
  /** Roles that went live since the talent last opened this search. */
  newMatchCount: z.number().int().nonnegative(),
  lastAlertedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SavedSearchView = z.infer<typeof SavedSearchView>;

export const SavedSearchListResult = z.object({
  // Newest first. Bounded by SAVED_SEARCHES_MAX_PER_TALENT, so returned whole.
  items: z.array(SavedSearchView),
});
export type SavedSearchListResult = z.infer<typeof SavedSearchListResult>;

/** The deep link a SAVED_SEARCH_MATCH notification carries. */
export function savedSearchActionRoute(savedSearchId: string): string {
  return `/saved?seg=searches&search=${encodeURIComponent(savedSearchId)}`;
}
