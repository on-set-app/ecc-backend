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

// =============================================================================
// TalentSearchQuery — producer-side talent browse, Sprint 3.
// -----------------------------------------------------------------------------
// Optional facets (category / gender / governorate) + cursor pagination.
// Skill-based + dialect-based ranking lands in Sprint 4 with the matching
// algorithm; for now this is a chronological list filtered by hard facets.
// =============================================================================
export const TalentSearchQuery = z
  .object({
    category: z.enum(TalentCategoryValues).optional(),
    gender: z.enum(GenderValues).optional(),
    governorate: z.string().trim().min(1).max(80).optional(),
    // Inclusive age range (years). The repo converts these to dob bounds
    // server-side using the current date. Both optional; either / both /
    // neither are valid. Min/max bound mirrors the talent intake form.
    ageMin: z.coerce.number().int().min(13).max(99).optional(),
    ageMax: z.coerce.number().int().min(13).max(99).optional(),
    // True = restrict to talents whose openToTravel flag is set. Absent
    // means no restriction (both willing-to-travel and not are returned).
    openToTravel: z.coerce.boolean().optional(),
    cursor: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .refine(
    (q) => q.ageMin === undefined || q.ageMax === undefined || q.ageMin <= q.ageMax,
    { message: 'ageMin must be ≤ ageMax', path: ['ageMin'] },
  );
export type TalentSearchQuery = z.infer<typeof TalentSearchQuery>;

// Compact row shape for producer-side talent search results. Strictly
// smaller than TalentPublicView — drops bio (500 chars), voiceSamples
// (audio URLs), full skills/languages/dialects arrays. The full profile
// loads when the producer drills into a row.
export const TalentSearchRow = z.object({
  id: z.string(),
  displayName: z.string(),
  primaryPhotoUrl: z.string().url().nullable(),
  categories: z.array(z.enum(TalentCategoryValues)),
  // Age is bucketed (e.g. '25-34') instead of exact for privacy parity
  // with the public view; null when hideAge or isMinor.
  ageBucket: z.string().nullable(),
  governorate: z.string(),
  // City masked to null when locationPrecision = GOVERNORATE.
  city: z.string().nullable(),
  heightCm: z.number().int().nullable(),
  lastActiveBucket: z.enum(['today', 'this_week', 'this_month', 'older']),
  verified: z.boolean(),
});
export type TalentSearchRow = z.infer<typeof TalentSearchRow>;

export const TalentSearchResult = z.object({
  items: z.array(z.lazy(() => TalentSearchRow)),
  nextCursor: z.string().nullable(),
});
export type TalentSearchResult = {
  items: TalentSearchRow[];
  nextCursor: string | null;
};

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
