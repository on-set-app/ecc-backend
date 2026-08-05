import { z } from 'zod';
import {
  DialectValues,
  GenderValues,
  LocationPrecisionValues,
  normalizeTalentCategories,
  ProfileVisibilityValues,
  SocialPlatformValues,
  TalentCategoryInputValues,
  TalentCategoryValues,
  type SocialPlatform,
} from '../enums';
import { SKILL_LEVELS, skillMeta } from '../taxonomy/skills';
import { TalentCategoryField } from './category';
import { MediaAssetView } from './media';
import { SafeNameField } from './name';

// =============================================================================
// Structured skills (ON-SET Phase 3) — canonical Arabic values from
// shared/taxonomy/skills.ts, optional per-skill proficiency level where the
// skill's subgroup defines a scale. Stored in TalentProfile.skillsDetailed
// (jsonb); the service mirrors the bare skill values into the legacy
// `skills` String[] on every write so search/matching keep working
// unchanged. Free-form `skills` input remains accepted for old clients.
// =============================================================================

export const TALENT_SKILLS_DETAILED_MAX = 40;

export const SkillPick = z.object({
  skill: z.string().trim().min(1),
  level: z.string().trim().min(1).optional(),
});
export type SkillPick = z.infer<typeof SkillPick>;

export const SkillsDetailedInput = z
  .array(SkillPick)
  .max(TALENT_SKILLS_DETAILED_MAX)
  .superRefine((picks, ctx) => {
    const seen = new Set<string>();
    picks.forEach((pick, index) => {
      if (seen.has(pick.skill)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'skill'],
          message: `duplicate skill ${pick.skill}`,
        });
      }
      seen.add(pick.skill);
      const meta = skillMeta(pick.skill);
      if (!meta) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'skill'],
          message: `unknown skill ${pick.skill}`,
        });
        return;
      }
      if (pick.level === undefined) return;
      if (!meta.levels) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'level'],
          message: 'this skill does not take a proficiency level',
        });
      } else if (!SKILL_LEVELS[meta.levels].ar.includes(pick.level)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'level'],
          message: `level is not part of the ${meta.levels} scale`,
        });
      }
    });
  });
export type SkillsDetailedInput = z.infer<typeof SkillsDetailedInput>;

// =============================================================================
// Social links — talent-managed row of external profiles, shown as an icon
// row on the public profile. Stored as an ordered jsonb array; PATCH
// semantics are full-array replace (same as skills/languages).
// =============================================================================

export const SOCIAL_LINKS_MAX = SocialPlatformValues.length;
export const SOCIAL_URL_MAX_LENGTH = 300;

// Host allowlist per platform (leading "www." is stripped before matching;
// subdomains of an allowed host also pass). WEBSITE accepts any https host.
export const SOCIAL_PLATFORM_HOSTS: Readonly<Record<SocialPlatform, readonly string[]>> = {
  INSTAGRAM: ['instagram.com'],
  TIKTOK: ['tiktok.com'],
  YOUTUBE: ['youtube.com', 'youtu.be'],
  FACEBOOK: ['facebook.com', 'fb.com'],
  X: ['x.com', 'twitter.com'],
  IMDB: ['imdb.com'],
  WEBSITE: [],
};

export const SocialLink = z.object({
  platform: z.enum(SocialPlatformValues),
  url: z
    .string()
    .trim()
    .url()
    .max(SOCIAL_URL_MAX_LENGTH)
    .startsWith('https://'),
});
export type SocialLink = z.infer<typeof SocialLink>;

function socialHostAllowed(platform: SocialPlatform, url: string): boolean {
  const allowed = SOCIAL_PLATFORM_HOSTS[platform];
  if (allowed.length === 0) return true; // WEBSITE: any https host
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  const host = hostname.startsWith('www.') ? hostname.slice(4) : hostname;
  return allowed.some((h) => host === h || host.endsWith(`.${h}`));
}

export const SocialLinksInput = z
  .array(SocialLink)
  .max(SOCIAL_LINKS_MAX)
  .superRefine((links, ctx) => {
    const seen = new Set<SocialPlatform>();
    links.forEach((link, index) => {
      if (seen.has(link.platform)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'platform'],
          message: `duplicate platform ${link.platform}`,
        });
      }
      seen.add(link.platform);
      if (!socialHostAllowed(link.platform, link.url)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'url'],
          message: `url host is not valid for ${link.platform}`,
        });
      }
    });
  });
export type SocialLinksInput = z.infer<typeof SocialLinksInput>;

export const CreateTalentProfileInput = z.object({
  displayName: z.string().trim().min(2).max(80),
  // Phase 3 funnel: stage name collected at signup, distinct from the
  // User.fullName legal name. Display precedence (stageName || fullName)
  // is applied client-side when composing displayName.
  stageName: SafeNameField(2, 80).optional(),
  dob: z.string().datetime(),
  gender: z.enum(GenderValues),
  // Phase 3 wizard asks governorate only; city stays optional (stored as
  // '' when absent — the column is NOT NULL and views render it as-is).
  city: z.string().trim().min(1).optional(),
  governorate: z.string().trim().min(1),
  // Accepts legacy category values from shipped clients; always stores
  // canonical (min/max bound the RAW input — normalization may dedupe
  // two legacy values into one canonical, which is fine). Max 6 = the
  // full ON-SET taxonomy (prototype allows selecting everything).
  categories: z
    .array(z.enum(TalentCategoryInputValues))
    .min(1)
    .max(6)
    .transform((values) => normalizeTalentCategories(values)),
  heightCm: z.number().int().min(100).max(230).optional(),
  weightKg: z.number().int().min(30).max(200).optional(),
  languages: z.array(z.string()).default([]),
  dialects: z.array(z.enum(DialectValues)).default([]),
  skills: z.array(z.string()).max(30).default([]),
  skillsDetailed: SkillsDetailedInput.optional(),
  openToTravel: z.boolean().default(false),
  bio: z.string().max(500).optional(),
  socialLinks: SocialLinksInput.optional(),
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
    category: TalentCategoryField.optional(),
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
  // Cached reputation. Null avg until the first rating lands (count 0)
  // so clients can hide the stars instead of showing a fake 0.0.
  ratingAvg: z.number().nullable(),
  ratingCount: z.number().int(),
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
  stageName: z.string().nullable(),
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
  openToTravel: z.boolean(),
  // Cached reputation (see TalentSearchRow note on null semantics).
  ratingAvg: z.number().nullable(),
  ratingCount: z.number().int(),
  // Ordered public gallery (IMAGE + VIDEO only; AUDIO surfaces as
  // voiceSamples). Sorted by talent-controlled position. Only present on
  // single-profile reads — search rows never carry it.
  media: z.array(MediaAssetView),
  // Ordered external profiles rendered as an icon row.
  socialLinks: z.array(SocialLink),
});
export type TalentPublicView = z.infer<typeof TalentPublicView>;
