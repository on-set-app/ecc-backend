import type { ProducerProfile } from "@prisma/client";

import type {
  DiscoverRoleProducer,
  ProducerAccountGroup,
  ProducerAdminAccountFields,
  ProducerCompanyType,
  ProducerPublicView,
  SocialLink as SocialLinkView,
} from "@shared";
import { SocialLink, TRUST_PAID_ATTESTATION_MIN_SAMPLE } from "@shared";

import { accountGroupOf, accountTypeKeyOf } from "./producer-account.rules";

/**
 * Trust facts the profile row cannot supply on its own.
 *
 * Passed in rather than joined here so the mapper stays synchronous and every
 * caller has to state explicitly whether it looked them up. A caller that
 * doesn't (a cheap embed, a list row) gets nulls and a zero count — which is
 * honest, because it genuinely didn't check.
 */
export interface ProducerTrustFacts {
  readonly referenceNumber: string | null;
  readonly verifiedAt: Date | null;
  readonly projectsCount: number;
}

const NO_TRUST_FACTS: ProducerTrustFacts = {
  referenceNumber: null,
  verifiedAt: null,
  projectsCount: 0,
};

/**
 * Percentage of completed paid bookings the talent reported as paid on time.
 *
 * Returns null — never 0 — below the minimum sample. Two distinct reasons,
 * either one sufficient:
 *   - "0%" for "nobody has answered yet" reads as "this producer never pays",
 *     which would be a fabricated accusation.
 *   - Below the threshold, one talent's answer is visible as a 100%/0% swing,
 *     so the producer could work out who said it. Answering has to be safe.
 */
export function paidOnTimePctOf(p: {
  paidOnTimeCount: number;
  paidAttestationCount: number;
}): number | null {
  if (p.paidAttestationCount < TRUST_PAID_ATTESTATION_MIN_SAMPLE) return null;
  return Math.round((p.paidOnTimeCount / p.paidAttestationCount) * 100);
}

/** Round 4 set 3: what every talent-facing producer view adds. */
export interface ProducerProfileFacts {
  readonly accountGroup: ProducerAccountGroup;
  readonly accountTypeKey: string;
  readonly about: string | null;
  readonly socialLinks: SocialLinkView[];
}

/**
 * socialLinks is a jsonb column: validated on read, so a malformed row
 * degrades to [] instead of failing the read (as for talent).
 */
export function producerSocialLinksOf(
  p: Pick<ProducerProfile, "socialLinks">,
): SocialLinkView[] {
  const parsed = SocialLink.array().safeParse(p.socialLinks);
  return parsed.success ? parsed.data : [];
}

/** Group and type (derived when an older revision left them unset), about, links. */
export function toProducerProfileFacts(
  p: Pick<
    ProducerProfile,
    | "accountGroup"
    | "accountTypeKey"
    | "companyType"
    | "entityType"
    | "about"
    | "socialLinks"
  >,
): ProducerProfileFacts {
  const accountGroup = accountGroupOf(p);
  return {
    accountGroup,
    accountTypeKey: accountTypeKeyOf(p, accountGroup),
    about: p.about ?? null,
    socialLinks: producerSocialLinksOf(p),
  };
}

/** Round 4 set 3: what admin views of a producer add (contact person too). */
export function toProducerAdminAccountFields(
  p: Parameters<typeof toProducerProfileFacts>[0] &
    Pick<ProducerProfile, "contactName" | "jobTitle">,
): ProducerAdminAccountFields {
  return {
    ...toProducerProfileFacts(p),
    contactName: p.contactName ?? null,
    jobTitle: p.jobTitle ?? null,
  };
}

/** The producer on a discovery card. */
export function toDiscoverRoleProducer(
  p: ProducerProfile,
): DiscoverRoleProducer {
  return {
    id: p.id,
    companyName: p.companyName,
    verified: p.verified,
    ...toProducerProfileFacts(p),
  };
}

/**
 * UX phase B3b: a website is served only as an http(s) link. One stored
 * before the https rule may hold another scheme (javascript:, data:, ftp:):
 * it stays stored, and reads as null.
 */
function servableWebsite(website: string | null): string | null {
  if (website === null) return null;
  try {
    const { protocol } = new URL(website.trim());
    return protocol === "https:" || protocol === "http:" ? website : null;
  } catch {
    return null;
  }
}

export function toProducerPublicView(
  p: ProducerProfile,
  trust: ProducerTrustFacts = NO_TRUST_FACTS,
): ProducerPublicView {
  return {
    id: p.id,
    companyName: p.companyName,
    companyType: p.companyType as ProducerCompanyType,
    governorate: p.governorate,
    website: servableWebsite(p.website),
    verified: p.verified,
    logoUrl: p.logoUrl ?? null,
    foundedYear: p.foundedYear ?? null,
    // Null until the first rating so clients hide stars, not show 0.0.
    ratingAvg: p.ratingCount > 0 ? p.ratingAvg : null,
    ratingCount: p.ratingCount,
    // --- ON-SET Phase 6 trust surfaces -----------------------------------
    referenceNumber: trust.referenceNumber,
    verifiedAt: trust.verifiedAt ? trust.verifiedAt.toISOString() : null,
    projectsCount: trust.projectsCount,
    paidOnTimePct: paidOnTimePctOf(p),
    // --- Round 4 set 3 ----------------------------------------------------
    ...toProducerProfileFacts(p),
    // --- UX phase B3b -----------------------------------------------------
    country: p.country,
    portfolioLinks: p.portfolioLinks,
  };
}
