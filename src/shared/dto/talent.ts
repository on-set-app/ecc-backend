import { z } from 'zod';
import {
  DialectValues,
  GenderValues,
  LocationPrecisionValues,
  ProfileVisibilityValues,
  TalentCategoryValues,
} from '../enums';

export const CreateTalentProfileInput = z.object({
  displayName: z.string().trim().min(2).max(80),
  dob: z.string().datetime(),
  gender: z.enum(GenderValues),
  city: z.string().trim().min(1),
  governorate: z.string().trim().min(1),
  categories: z.array(z.enum(TalentCategoryValues)).min(1).max(4),
  heightCm: z.number().int().min(100).max(230).optional(),
  languages: z.array(z.string()).default([]),
  dialects: z.array(z.enum(DialectValues)).default([]),
  skills: z.array(z.string()).max(30).default([]),
  openToTravel: z.boolean().default(false),
  bio: z.string().max(500).optional(),
});
export type CreateTalentProfileInput = z.infer<typeof CreateTalentProfileInput>;

export const UpdateTalentProfileInput = CreateTalentProfileInput.partial();
export type UpdateTalentProfileInput = z.infer<typeof UpdateTalentProfileInput>;

export const UpdateTalentPrivacyInput = z.object({
  visibility: z.enum(ProfileVisibilityValues).optional(),
  hideAge: z.boolean().optional(),
  locationPrecision: z.enum(LocationPrecisionValues).optional(),
});
export type UpdateTalentPrivacyInput = z.infer<typeof UpdateTalentPrivacyInput>;

export const BlockProducerInput = z.object({
  producerId: z.string().trim().min(1),
});
export type BlockProducerInput = z.infer<typeof BlockProducerInput>;

// Voice sample exposed alongside dialects on the public view. One entry per
// dialect the talent has uploaded a sample for; clients tap-to-play.
export const VoiceSample = z.object({
  dialect: z.enum(DialectValues),
  url: z.string().url(),
  durationMs: z.number().int().nullable(),
});
export type VoiceSample = z.infer<typeof VoiceSample>;

export const TalentPublicView = z.object({
  id: z.string(),
  displayName: z.string(),
  bio: z.string().nullable(),
  categories: z.array(z.enum(TalentCategoryValues)),
  skills: z.array(z.string()),
  languages: z.array(z.string()),
  dialects: z.array(z.enum(DialectValues)),
  // The talent's tap-to-play voice samples per dialect.
  voiceSamples: z.array(VoiceSample),
  heightCm: z.number().int().nullable(),
  governorate: z.string(),
  city: z.string().nullable(),
  age: z.number().int().nullable(),
  ageBucket: z.string().nullable(),
  primaryPhotoUrl: z.string().url().nullable(),
  verified: z.boolean(),
  completeness: z.number().int().min(0).max(100),
  lastActiveBucket: z.enum(['today', 'this_week', 'this_month', 'older']),
});
export type TalentPublicView = z.infer<typeof TalentPublicView>;
