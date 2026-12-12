import { z } from "zod";

import { ConflictCheckValues, ConflictChecks } from "../enums";

// =============================================================================
// The `conflict` field — deprecated in round 4 set 2.
// -----------------------------------------------------------------------------
// The Calendar (a talent's blocked days and the schedule clash checks built on
// them) was removed in round 4 set 2. Four views still carry a `conflict`
// field for ONE release, because the round-4 TestFlight app parses them with
// schemas that require it. Nothing computes it any more and no query reads
// schedule data to fill it; each view sends a constant:
//
//   DiscoverRoleView.conflict   null          (nullable)
//   BookingView.conflict        null          (nullable)
//   InvitationView.conflict     null          (nullable)
//   HubInvitation.conflict      NO_CONFLICT   (non-nullable in that build)
//
// The constants are the values the old checker returned when nothing clashed,
// so the old build renders "no conflict" and never a warning. The field, this
// file and ConflictCheck* go in the next release.
// =============================================================================

/**
 * @deprecated Calendar removed in round 4 set 2; always no-conflict; field
 * removed next release.
 *
 * Status is always NONE and items always empty. The schema says exactly that,
 * so nothing on this side can start sending a clash again by accident.
 */
export const ConflictInfo = z.object({
  status: z.enum(ConflictCheckValues),
  items: z.tuple([]),
});
export type ConflictInfo = z.infer<typeof ConflictInfo>;

/**
 * @deprecated Calendar removed in round 4 set 2; always no-conflict; field
 * removed next release.
 *
 * What HubInvitation.conflict carries: the checker's old "nothing clashes"
 * answer.
 */
export const NO_CONFLICT: ConflictInfo = {
  status: ConflictChecks.None,
  items: [],
};
