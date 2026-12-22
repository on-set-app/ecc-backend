import type { ProfileVisibility as StoredVisibility } from "@prisma/client";

import {
  isApprovalLive,
  type PolicyProfile,
} from "../../verification/producer-verification.policy";

// =============================================================================
// UX phase B3a — who a talent is LISTED for (search, invitations, role-match
// alerts, and the first branch of a profile open). docs/ux-phase/B3a-value-lists.md
// -----------------------------------------------------------------------------
//   PUBLIC             every producer past the usual gates;
//   VERIFIED_PRODUCERS a verified producer only;
//   HIDDEN             nobody.
// A producer the talent is not listed for still opens the profile through the
// talent's own live application or a booking with them (TalentService
// assertProducerMayView, openableByProducer), as before. The legacy
// APPLICATIONS_ONLY reads HIDDEN.
//
// A verified producer is one whose verification is live right now
// (isApprovalLive: verified, and no end date or an end date still ahead), the
// badge rule. A lapsed approval does not count.
// =============================================================================

export type ListedVisibility = Extract<
  StoredVisibility,
  "PUBLIC" | "VERIFIED_PRODUCERS"
>;

/** Is this producer verified for the visibility rule right now? */
export function isVerifiedProducer(
  producer: PolicyProfile,
  now: Date = new Date(),
): boolean {
  return isApprovalLive(producer, now);
}

/** The visibilities a producer finds talent with in a list. */
export function listedVisibilities(
  producerVerified: boolean,
): ListedVisibility[] {
  return producerVerified ? ["PUBLIC", "VERIFIED_PRODUCERS"] : ["PUBLIC"];
}

/** Is a talent with this visibility listed for this producer? */
export function isListedFor(
  visibility: StoredVisibility,
  producerVerified: boolean,
): boolean {
  return (listedVisibilities(producerVerified) as StoredVisibility[]).includes(
    visibility,
  );
}
