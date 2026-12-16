import { z } from "zod";

import { ProjectTypeValues } from "../enums";

import { ProducerPublicView } from "./producer";
import { TalentPublicView } from "./talent";

// =============================================================================
// Credits & Productions — public profile work history.
// -----------------------------------------------------------------------------
// Replaces the Sprint 8 review surface. Source-of-truth = COMPLETED bookings.
//
// One COMPLETED booking projects to two views:
//   - CreditView      : a row on the talent's profile  ("I was in this")
//   - ProductionView  : a row on the producer's profile ("we made this")
//
// Productions aggregate per project — one row per Project, summing
// distinct booked talents within that project. So a producer who booked
// 3 talents on "Crossroads" sees one Productions row with talentCount=3,
// not three Productions rows.
// =============================================================================

export const CreditView = z.object({
  bookingId: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  // Deprecated scalar kept for set-2 builds: the key's legacyType.
  projectType: z.enum(ProjectTypeValues),
  // Round 4 set 3: the project's admin-managed type key.
  projectTypeKey: z.string(),
  roleTitle: z.string(),
  producerId: z.string(),
  producerCompanyName: z.string(),
  producerVerified: z.boolean(),
  completedAt: z.string().datetime(),
});
export type CreditView = z.infer<typeof CreditView>;

export const ProductionView = z.object({
  projectId: z.string(),
  projectTitle: z.string(),
  // Deprecated scalar kept for set-2 builds: the key's legacyType.
  projectType: z.enum(ProjectTypeValues),
  // Round 4 set 3: the project's admin-managed type key.
  projectTypeKey: z.string(),
  city: z.string(),
  // Distinct talents booked + completed on this project. Repeat bookings of
  // the same talent on the same project count once, not N times.
  talentCount: z.number().int().nonnegative(),
  // Most-recent completion date across the project's bookings; productions
  // panel sorts by this so freshly-finished projects float to the top.
  lastCompletedAt: z.string().datetime(),
});
export type ProductionView = z.infer<typeof ProductionView>;

// Embedded responses for the public profile endpoints. The bare *View shapes
// stay lean for places that don't need work history (search results, lookups).

export const TalentPublicProfile = TalentPublicView.extend({
  credits: z.array(CreditView),
  creditsTotal: z.number().int().nonnegative(),
});
export type TalentPublicProfile = z.infer<typeof TalentPublicProfile>;

export const ProducerPublicProfile = ProducerPublicView.extend({
  // Surface the producer's casting city + member-since timestamp on the
  // profile screen. ProducerPublicView is also used in lighter contexts
  // (Explore feed card) that shouldn't pay for these fields.
  city: z.string(),
  memberSince: z.string().datetime(),
  productions: z.array(ProductionView),
  productionsTotal: z.number().int().nonnegative(),
});
export type ProducerPublicProfile = z.infer<typeof ProducerPublicProfile>;

// Paginated drilldown — credits only for now; productions drilldown lands
// when a producer's total > the embedded panel cap.

export const CreditList = z.object({
  items: z.array(CreditView),
  nextCursor: z.string().nullable(),
});
export type CreditList = z.infer<typeof CreditList>;

export const CreditListQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type CreditListQuery = z.infer<typeof CreditListQuery>;
