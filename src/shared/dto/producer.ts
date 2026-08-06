import { z } from 'zod';

export const ProducerCompanyTypeValues = ['studio', 'agency', 'freelance', 'brand'] as const;
export type ProducerCompanyType = (typeof ProducerCompanyTypeValues)[number];
export const ProducerCompanyTypes = {
  STUDIO: 'studio',
  AGENCY: 'agency',
  FREELANCE: 'freelance',
  BRAND: 'brand',
} as const satisfies Record<string, ProducerCompanyType>;

export const CreateProducerProfileInput = z.object({
  companyName: z.string().trim().min(2).max(120),
  companyType: z.enum(ProducerCompanyTypeValues),
  city: z.string().trim().min(1),
  governorate: z.string().trim().min(1),
  website: z.string().url().optional(),
});
export type CreateProducerProfileInput = z.infer<typeof CreateProducerProfileInput>;

export const UpdateProducerProfileInput = CreateProducerProfileInput.partial();
export type UpdateProducerProfileInput = z.infer<typeof UpdateProducerProfileInput>;

export const ProducerPublicView = z.object({
  id: z.string(),
  companyName: z.string(),
  companyType: z.enum(ProducerCompanyTypeValues),
  governorate: z.string(),
  website: z.string().url().nullable(),
  verified: z.boolean(),
  // Cached reputation. Null avg until the first rating lands (count 0)
  // so clients can hide the stars instead of showing a fake 0.0.
  ratingAvg: z.number().nullable(),
  ratingCount: z.number().int(),

  // --- Trust surfaces (ON-SET Phase 6) ---------------------------------
  // What the platform actually checked, and when. Renders as
  // "Film Syndicate licence #4471 · checked 12 Jun 2026". Both null for a
  // producer who was verified before Phase 6 recorded reference numbers —
  // the `verified` flag still stands on its own.
  referenceNumber: z.string().nullable(),
  verifiedAt: z.string().datetime().nullable(),
  // Published projects. A cheap, honest proxy for "have they actually cast
  // anything" that cannot be inflated by spending.
  projectsCount: z.number().int(),
  // Percentage of completed PAID bookings the talent reported as paid on
  // time. **Null below TRUST_PAID_ATTESTATION_MIN_SAMPLE** — never 0.
  // Returning 0 for "nobody has answered yet" would libel a producer who
  // has simply never been asked. This number is talent-reported, not
  // verified; UI copy must say so.
  paidOnTimePct: z.number().int().min(0).max(100).nullable(),
});
export type ProducerPublicView = z.infer<typeof ProducerPublicView>;
