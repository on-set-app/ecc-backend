import type { ProducerProfile } from '@prisma/client';

import type { ProducerCompanyType, ProducerPublicView } from '@shared';

export function toProducerPublicView(p: ProducerProfile): ProducerPublicView {
  return {
    id: p.id,
    companyName: p.companyName,
    companyType: p.companyType as ProducerCompanyType,
    governorate: p.governorate,
    website: p.website ?? null,
    verified: p.verified,
    // Null until the first rating so clients hide stars, not show 0.0.
    ratingAvg: p.ratingCount > 0 ? p.ratingAvg : null,
    ratingCount: p.ratingCount,
  };
}
