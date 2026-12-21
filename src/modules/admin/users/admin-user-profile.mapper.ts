import type { ProducerProfile } from "@prisma/client";

import type {
  AdminProducerProfileView,
  HiddenState,
  ProducerVerificationSummary,
} from "@shared";

import { toProducerAdminAccountFields } from "../../producer/producer.mapper";

/** Moderation state shared by both profile kinds on the user-detail page. */
export function hiddenStateOf(profile: {
  hiddenAt: Date | null;
  hiddenReason: string | null;
  hiddenBy: string | null;
}): HiddenState {
  return {
    hiddenAt: profile.hiddenAt?.toISOString() ?? null,
    hiddenReason: profile.hiddenReason,
    hiddenBy: profile.hiddenBy,
  };
}

/**
 * The producer block of the admin user-detail page. Round 4 set 3 adds the
 * entity type, the business verification summary (the same shape the admin
 * verification rows carry) and the account facts the producer filled in at
 * sign-up, contact person included.
 */
export function toAdminProducerProfileView(
  profile: ProducerProfile,
  verificationSummary: ProducerVerificationSummary,
): AdminProducerProfileView {
  return {
    id: profile.id,
    companyName: profile.companyName,
    companyType: profile.companyType,
    city: profile.city,
    governorate: profile.governorate,
    verified: profile.verified,
    canSearchTalent: profile.canSearchTalent,
    firstProjectApprovedAt:
      profile.firstProjectApprovedAt?.toISOString() ?? null,
    ratingAvg: profile.ratingAvg ?? null,
    ratingCount: profile.ratingCount,
    entityType: profile.entityType,
    verificationSummary,
    // UX phase B3b.
    country: profile.country,
    portfolioLinks: profile.portfolioLinks,
    ...hiddenStateOf(profile),
    ...toProducerAdminAccountFields(profile),
  };
}
