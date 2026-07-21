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
});
export type ProducerPublicView = z.infer<typeof ProducerPublicView>;
