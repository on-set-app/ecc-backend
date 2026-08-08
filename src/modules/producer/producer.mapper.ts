import type { ProducerProfile } from '@prisma/client';

import type { ProducerCompanyType, ProducerPublicView } from '@shared';
import { TRUST_PAID_ATTESTATION_MIN_SAMPLE } from '@shared';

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

export function toProducerPublicView(
  p: ProducerProfile,
  trust: ProducerTrustFacts = NO_TRUST_FACTS,
): ProducerPublicView {
  return {
    id: p.id,
    companyName: p.companyName,
    companyType: p.companyType as ProducerCompanyType,
    governorate: p.governorate,
    website: p.website ?? null,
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
  };
}
