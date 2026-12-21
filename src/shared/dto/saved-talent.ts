import { z } from "zod";

import { TalentSearchRow } from "./talent";

// =============================================================================
// Saved talent — a producer's private bookmarks (talent profile phase, B5).
// -----------------------------------------------------------------------------
//   POST   /v1/talents/:id/save            → SaveTalentResult (idempotent)
//   DELETE /v1/talents/:id/save            → UnsaveTalentResult (idempotent)
//   GET    /v1/producers/me/saved-talent   → SavedTalentList, newest save first
//
// PRODUCER only. Saving needs the same access as opening the profile, and
// answers with the error GET /v1/public/talents/:id would give. The talent is
// never told: no notification, no count, nothing on the talent's side.
// =============================================================================

/** Listable saves one producer may keep (409 SAVED_TALENT_LIMIT at it). */
export const SAVED_TALENT_MAX = 500;

/** POST /v1/talents/:id/save. A repeat save returns the original savedAt. */
export const SaveTalentResult = z.object({
  saved: z.literal(true),
  savedAt: z.string().datetime(),
});
export type SaveTalentResult = z.infer<typeof SaveTalentResult>;

/** DELETE /v1/talents/:id/save. Also the answer when nothing was saved. */
export const UnsaveTalentResult = z.object({
  saved: z.literal(false),
});
export type UnsaveTalentResult = z.infer<typeof UnsaveTalentResult>;

export const SavedTalentListQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type SavedTalentListQuery = z.infer<typeof SavedTalentListQuery>;

/** A talent search row plus when the producer saved it. */
export const SavedTalentRow = TalentSearchRow.extend({
  savedAt: z.string().datetime(),
});
export type SavedTalentRow = z.infer<typeof SavedTalentRow>;

/**
 * Only talent the producer can open right now. A talent who blocked them, a
 * hidden or deleted profile, or one whose visibility no longer reaches them
 * is left out but stays saved, and comes back once they can open it again.
 */
export const SavedTalentList = z.object({
  items: z.array(SavedTalentRow),
  nextCursor: z.string().nullable(),
});
export type SavedTalentList = z.infer<typeof SavedTalentList>;
