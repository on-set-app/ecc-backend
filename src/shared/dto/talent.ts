import { z } from "zod";
import { EgyptGovernorates } from "../taxonomy/egypt";
import {
  BloodTypeValues,
  ClothingSizeValues,
  DialectValues,
  EducationLevelValues,
  EyeColorValues,
  EyewearValues,
  GenderValues,
  HairColorValues,
  HairLengthValues,
  HairTextureValues,
  LocationPrecisionValues,
  MaritalStatusValues,
  normalizeTalentCategories,
  ProfileVisibilityValues,
  SkinToneValues,
  SocialPlatformValues,
  TalentCategoryInputValues,
  TalentCategoryValues,
  TalentPromptValues,
  TravelReadinessValues,
  type SocialPlatform,
} from "../enums";
import { TRUST_LADDER_MAX } from "../constants/trust";
import { FEAR_CHIPS, LOOK_CHANGE_CHIPS } from "../taxonomy/attributes";
import {
  BLOCK_NOTE_MAX,
  BLOCK_REASON_NEEDING_NOTE,
  BlockReasonValues,
} from "../taxonomy/block-reasons";
import { TalentCategoryField } from "./category";
import { MediaAssetView } from "./media";
import { SafeDisplayNameField, SafeNameField } from "./name";

// =============================================================================
// Structured skills (ON-SET Phase 3) — picks of the skills taxonomy by stored
// value, with an optional proficiency level where the skill's section defines
// a scale. Stored in TalentProfile.skillsDetailed (jsonb); the service
// mirrors the bare skill values into the legacy `skills` String[] on every
// write so search/matching keep working unchanged. Free-form `skills` input
// remains accepted for old clients.
//
// Round 3: the taxonomy is database data (GET /v1/taxonomy/skills), so this
// schema checks shape only (size, duplicates). The API validates each pick
// against the live taxonomy — known skill, level on its scale, no NEW pick
// of an archived skill — and answers 400 VALIDATION_FAILED with the field
// path (skillsDetailed.<i>.skill | .level).
// =============================================================================

export const TALENT_SKILLS_DETAILED_MAX = 40;

/** A stored pick, as views return it: `level` is a string or absent. */
export const SkillPick = z.object({
  skill: z.string().trim().min(1),
  level: z.string().trim().min(1).optional(),
});
export type SkillPick = z.infer<typeof SkillPick>;

/**
 * A pick on input (round 4 set 3): `level` may also be `null`.
 *   string — set the level (it must be on the skill's section scale)
 *   null   — clear a stored level
 *   absent — no level, except on a BACKGROUND / LICENCE section, where the
 *            stored level is kept (SKILL_LEVEL_SCALES_KEPT_WHEN_OMITTED)
 * The server stores and returns SkillPick: never a null level.
 */
export const SkillPickInput = z.object({
  skill: z.string().trim().min(1),
  level: z.string().trim().min(1).nullable().optional(),
});
export type SkillPickInput = z.infer<typeof SkillPickInput>;

export const SkillsDetailedInput = z
  .array(SkillPickInput)
  .max(TALENT_SKILLS_DETAILED_MAX)
  .superRefine((picks, ctx) => {
    const seen = new Set<string>();
    picks.forEach((pick, index) => {
      if (seen.has(pick.skill)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "skill"],
          message: `duplicate skill ${pick.skill}`,
        });
      }
      seen.add(pick.skill);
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
export const SOCIAL_PLATFORM_HOSTS: Readonly<
  Record<SocialPlatform, readonly string[]>
> = {
  INSTAGRAM: ["instagram.com"],
  TIKTOK: ["tiktok.com"],
  YOUTUBE: ["youtube.com", "youtu.be"],
  FACEBOOK: ["facebook.com", "fb.com"],
  X: ["x.com", "twitter.com"],
  IMDB: ["imdb.com"],
  LINKEDIN: ["linkedin.com"],
  WEBSITE: [],
};

export const SocialLink = z.object({
  platform: z.enum(SocialPlatformValues),
  url: z
    .string()
    .trim()
    .url()
    .max(SOCIAL_URL_MAX_LENGTH)
    .startsWith("https://"),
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
  const host = hostname.startsWith("www.") ? hostname.slice(4) : hostname;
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
          code: "custom",
          path: [index, "platform"],
          message: `duplicate platform ${link.platform}`,
        });
      }
      seen.add(link.platform);
      if (!socialHostAllowed(link.platform, link.url)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "url"],
          message: `url host is not valid for ${link.platform}`,
        });
      }
    });
  });
export type SocialLinksInput = z.infer<typeof SocialLinksInput>;

// =============================================================================
// Comp-card attributes (ON-SET Phase 4) — the complete-profile hub's ~22
// structured fields. Optional and NULLABLE: absent means "leave as is",
// explicit null means "erase this value" (the hub must be able to take
// back a sensitive answer — review finding). Enum values
// are stable wire identifiers (display strings live in mobile i18n);
// fears / lookChanges store canonical Arabic chip values from
// shared/taxonomy/attributes.ts (same policy as skills).
// =============================================================================

const dedupe = <T>(values: readonly T[]): T[] => Array.from(new Set(values));

export const CompCardAttributeFields = {
  skinTone: z.enum(SkinToneValues).nullish(),
  clothingSize: z.enum(ClothingSizeValues).nullish(),
  shoeSizeEu: z.number().int().min(20).max(60).nullish(),
  hairColor: z.enum(HairColorValues).nullish(),
  hairTexture: z.enum(HairTextureValues).nullish(),
  hairLength: z.enum(HairLengthValues).nullish(),
  eyeColor: z.enum(EyeColorValues).nullish(),
  hasTattoo: z.boolean().nullish(),
  // Free text; only meaningful alongside hasTattoo = true (conditional
  // field in the hub — server stores whatever pair the client sends).
  tattooLocation: z.string().trim().min(1).max(80).nullish(),
  eyewear: z.enum(EyewearValues).nullish(),
  hasBraces: z.boolean().nullish(),
  isUnionMember: z.boolean().nullish(),
  hasPassport: z.boolean().nullish(),
  travelReadiness: z.enum(TravelReadinessValues).nullish(),
  fears: z
    .array(z.enum(FEAR_CHIPS))
    .max(FEAR_CHIPS.length)
    .transform(dedupe)
    .nullish(),
  lookChanges: z
    .array(z.enum(LOOK_CHANGE_CHIPS))
    .max(LOOK_CHANGE_CHIPS.length)
    .transform(dedupe)
    .nullish(),
  bloodType: z.enum(BloodTypeValues).nullish(),
  maritalStatus: z.enum(MaritalStatusValues).nullish(),
  educationLevel: z.enum(EducationLevelValues).nullish(),
  allergies: z.string().trim().min(1).max(200).nullish(),
  scars: z.string().trim().min(1).max(200).nullish(),
} as const;

// =============================================================================
// External work (ON-SET Phase 4) — self-added credits, disclaimered on the
// profile as "links you add yourself" vs the platform-verified Work
// history. Wire-up of the Phase 2 ExternalCredit model.
// =============================================================================

export const EXTERNAL_CREDITS_MAX = 10;

export const ExternalCreditInput = z.object({
  title: z.string().trim().min(2).max(120),
  url: z.string().trim().url().max(300).startsWith("https://").optional(),
  year: z.number().int().min(1950).max(2100).optional(),
  client: z.string().trim().min(1).max(80).optional(),
  note: z.string().trim().min(1).max(200).optional(),
});
export type ExternalCreditInput = z.infer<typeof ExternalCreditInput>;

export const ExternalCreditView = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string().nullable(),
  year: z.number().int().nullable(),
  client: z.string().nullable(),
  note: z.string().nullable(),
});
export type ExternalCreditView = z.infer<typeof ExternalCreditView>;

// Q1.9 (QA F-04): the marketplace is adult-only until kid accounts ship —
// a 12-year-old profile was accepted and then silently invisible. Enforced
// at the boundary, like KID_TALENT is refused in SetRoleInput.
export const TALENT_MIN_AGE_YEARS = 18;
export const TALENT_MAX_AGE_YEARS = 100;
export function isAdultDob(iso: string, now: Date = new Date()): boolean {
  const dob = new Date(iso);
  if (Number.isNaN(dob.getTime())) return false;
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - TALENT_MIN_AGE_YEARS);
  const oldest = new Date(now);
  oldest.setUTCFullYear(oldest.getUTCFullYear() - TALENT_MAX_AGE_YEARS);
  return dob <= cutoff && dob >= oldest;
}

// QA 2026-11-02: skills and languages were unbounded — element length and
// list size both. Skills match the role-side bound (60); languages are
// short labels.
export const TALENT_SKILL_MAX_LENGTH = 60;
export const TALENT_SKILLS_MAX = 30;
export const TALENT_LANGUAGE_MAX_LENGTH = 40;
export const TALENT_LANGUAGES_MAX = 20;
const SkillList = z
  .array(z.string().trim().min(1).max(TALENT_SKILL_MAX_LENGTH))
  .max(TALENT_SKILLS_MAX);
const LanguageList = z
  .array(z.string().trim().min(1).max(TALENT_LANGUAGE_MAX_LENGTH))
  .max(TALENT_LANGUAGES_MAX);

/**
 * Raw cap on `categories` in a profile write (round 4 set 3; was 6). Ten
 * canonical values plus room for an old build's legacy duplicates; the
 * normalized list is what gets stored.
 */
export const TALENT_CATEGORIES_INPUT_MAX = 12;

export const CreateTalentProfileInput = z.object({
  // QA 2026-11-02: bidi controls stripped, markup refused.
  displayName: SafeDisplayNameField(2, 80),
  // Phase 3 funnel: stage name collected at signup, distinct from the
  // User.fullName legal name. Display precedence (stageName || fullName)
  // is applied client-side when composing displayName.
  stageName: SafeNameField(2, 80).optional(),
  dob: z
    .string()
    .datetime()
    .refine((iso) => isAdultDob(iso), {
      message: `Talent must be at least ${TALENT_MIN_AGE_YEARS} years old`,
    }),
  gender: z.enum(GenderValues),
  // Phase 3 wizard asks governorate only; city stays optional (stored as
  // '' when absent — the column is NOT NULL and views render it as-is).
  city: z.string().trim().min(1).optional(),
  // Q2.9: taxonomy key, localised client-side.
  governorate: z.enum(EgyptGovernorates),
  // Accepts legacy category values from shipped clients; always stores
  // canonical (min/max bound the RAW input — normalization may dedupe
  // two legacy values into one canonical, which is fine, so the stored list
  // never exceeds TalentCategoryValues.length).
  categories: z
    .array(z.enum(TalentCategoryInputValues))
    .min(1)
    .max(TALENT_CATEGORIES_INPUT_MAX)
    .transform((values) => normalizeTalentCategories(values)),
  heightCm: z.number().int().min(100).max(230).optional(),
  weightKg: z.number().int().min(30).max(200).optional(),
  languages: LanguageList.default([]),
  dialects: z.array(z.enum(DialectValues)).default([]),
  skills: SkillList.default([]),
  skillsDetailed: SkillsDetailedInput.optional(),
  openToTravel: z.boolean().default(false),
  // Nullable like the comp-card fields: a cleared bio must erase, not
  // round-trip as an empty string.
  bio: z.string().max(500).nullish(),
  socialLinks: SocialLinksInput.optional(),
  // Phase 4 comp-card attributes (complete-profile hub). Writing
  // travelReadiness also derives openToTravel server-side (readiness
  // beyond OWN_GOVERNORATE ⇒ open to travel) — old clients keep writing
  // openToTravel directly.
  ...CompCardAttributeFields,
});
export type CreateTalentProfileInput = z.infer<typeof CreateTalentProfileInput>;

// `.partial()` alone is NOT safe here: zod v4 keeps a field's `.default()`
// through `.partial()`, so parsing `{bio}` on the mobile side emitted
// `{bio, skills: [], languages: [], dialects: [], openToTravel: false}` and
// a PATCH that touched one field silently WIPED the others (the backend
// applies every present key). zod v3 does not do this, so the backend
// contract looked fine in isolation. Re-declaring the four defaulted
// fields as plain optionals makes absence mean absence in both majors.
export const UpdateTalentProfileInput =
  CreateTalentProfileInput.partial().extend({
    // Q1.9 (QA F-08): date of birth is set once. A PATCH that carries it used
    // to answer 200 and drop the field, so the client believed the edit saved.
    dob: z.undefined({ invalid_type_error: "dob is immutable" }),
    languages: LanguageList.optional(),
    dialects: z.array(z.enum(DialectValues)).optional(),
    skills: SkillList.optional(),
    openToTravel: z.boolean().optional(),
  });
export type UpdateTalentProfileInput = z.infer<typeof UpdateTalentProfileInput>;

export const UpdateTalentPrivacyInput = z.object({
  visibility: z.enum(ProfileVisibilityValues).optional(),
  hideAge: z.boolean().optional(),
  locationPrecision: z.enum(LocationPrecisionValues).optional(),
});
export type UpdateTalentPrivacyInput = z.infer<typeof UpdateTalentPrivacyInput>;

// =============================================================================
// Blocking with a reason (round 4 set 3, decision 7) —
// POST /v1/talents/me/block.
// -----------------------------------------------------------------------------
// Set-2 builds send `{ producerId }` only, so every new field is optional and
// the object is not strict (unknown keys are stripped, never refused). A note
// is required when the reason is OTHER. Every block, with or without a
// reason, runs the cascade in one transaction and answers 200 with
// BlockProducerResult (was 204, no body).
// =============================================================================

export const BlockProducerInput = z
  .object({
    /** Producer PROFILE id (unchanged). */
    producerId: z.string().trim().min(1),
    reason: z.enum(BlockReasonValues).optional(),
    note: z.string().trim().max(BLOCK_NOTE_MAX).optional(),
    alsoReport: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    if (value.reason === BLOCK_REASON_NEEDING_NOTE && !value.note) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["note"],
        message: `A note is required when the reason is ${BLOCK_REASON_NEEDING_NOTE}`,
      });
    }
  });
export type BlockProducerInput = z.infer<typeof BlockProducerInput>;

/** What the block changed. Counts are usually 0 on a repeat block. */
export const BlockProducerResult = z.object({
  /** SUBMITTED / SHORTLISTED applications on the producer's projects → WITHDRAWN. */
  withdrawnApplications: z.number().int().min(0),
  /** ISSUED offers from the producer → DECLINED. */
  declinedBookings: z.number().int().min(0),
  /**
   * Round 4 simplification 02: ACCEPTED bookings with the producer whose
   * shoot had not ended → CANCELLED (reason BLOCKED). Ones whose shoot
   * ended stay as they are, read only.
   */
  cancelledBookings: z.number().int().min(0),
  /** PENDING invitations from the producer → DECLINED. */
  declinedInvitations: z.number().int().min(0),
  /** Open threads between the two → closed (ARCHIVED). */
  closedThreads: z.number().int().min(0),
  /** Set when alsoReport filed a report, or matched an open one. */
  reportId: z.string().nullable(),
});
export type BlockProducerResult = z.infer<typeof BlockProducerResult>;

// =============================================================================
// Block preview (round 4 simplification 02) —
// GET /v1/talents/me/block-preview?producerId=…
// -----------------------------------------------------------------------------
// What a block on that producer would cancel if it ran now: the talent's
// ACCEPTED bookings with them whose shoot has not ended (the block cascade's
// own rule). The block sheet warns when the list is not empty. An unknown
// producer id gives an empty list, never an error.
// =============================================================================

export const BlockPreviewQuery = z.object({
  /** Producer PROFILE id, as for POST /v1/talents/me/block. */
  producerId: z.string().trim().min(1),
});
export type BlockPreviewQuery = z.infer<typeof BlockPreviewQuery>;

export const BlockPreviewBooking = z.object({
  bookingId: z.string(),
  projectTitle: z.string(),
  roleTitle: z.string(),
  shootStart: z.string().datetime().nullable(),
  shootEnd: z.string().datetime().nullable(),
});
export type BlockPreviewBooking = z.infer<typeof BlockPreviewBooking>;

export const BlockPreviewResult = z.object({
  producerId: z.string(),
  /** The bookings a block would cancel now, soonest shoot first. */
  cancelsBookings: z.array(BlockPreviewBooking),
});
export type BlockPreviewResult = z.infer<typeof BlockPreviewResult>;

// =============================================================================
// BlockedProducerList — N-07 Blocked accounts (GET /v1/talents/me/blocks).
// -----------------------------------------------------------------------------
// The talent's own block list, newest block first, so they can undo one.
// Only what a row needs to be recognised: company name, type, logo and the
// verified check. No contact details (website, city, the producer's user)
// ever ride this payload. Producers whose account was deleted are left out:
// there is no one left to recognise.
// =============================================================================

/**
 * Most producers one talent can block. POST /talents/me/block answers 409
 * TALENT_BLOCK_LIMIT past it, so every block in force fits in the list and
 * can be seen and undone there.
 */
export const BLOCKED_PRODUCERS_MAX = 200;

/** The block list returns every block, so its cap is the blocking cap. */
export const BLOCKED_PRODUCERS_LIST_MAX = BLOCKED_PRODUCERS_MAX;

export const BlockedProducerView = z.object({
  producerId: z.string(),
  companyName: z.string(),
  companyType: z.string(),
  logoUrl: z.string().nullable(),
  verified: z.boolean(),
});
export type BlockedProducerView = z.infer<typeof BlockedProducerView>;

export const BlockedProducerList = z.object({
  items: z.array(BlockedProducerView).max(BLOCKED_PRODUCERS_LIST_MAX),
});
export type BlockedProducerList = z.infer<typeof BlockedProducerList>;

// =============================================================================
// TalentSearchQuery — producer-side talent browse, Sprint 3.
// -----------------------------------------------------------------------------
// Optional facets (category / gender / governorate) + cursor pagination.
// Skill-based + dialect-based ranking lands in Sprint 4 with the matching
// algorithm; for now this is a chronological list filtered by hard facets.
// =============================================================================
/** Longest name query the talent search accepts. */
export const TALENT_SEARCH_QUERY_MAX = 60;

export const TalentSearchQuery = z
  .object({
    category: TalentCategoryField.optional(),
    gender: z.enum(GenderValues).optional(),
    governorate: z.enum(EgyptGovernorates).optional(),
    // Inclusive age range (years). The repo converts these to dob bounds
    // server-side using the current date. Both optional; either / both /
    // neither are valid. Min/max bound mirrors the talent intake form.
    ageMin: z.coerce.number().int().min(13).max(99).optional(),
    ageMax: z.coerce.number().int().min(13).max(99).optional(),
    // True = restrict to talents whose openToTravel flag is set. Absent
    // means no restriction (both willing-to-travel and not are returned).
    openToTravel: z.coerce.boolean().optional(),
    // Name search: matches the display name or the stage name, any case,
    // anywhere in the name. Trimmed; blank is treated as absent.
    q: z
      .string()
      .trim()
      .max(TALENT_SEARCH_QUERY_MAX)
      .optional()
      .transform((v) => (v ? v : undefined)),
    cursor: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .refine(
    (q) =>
      q.ageMin === undefined || q.ageMax === undefined || q.ageMin <= q.ageMax,
    { message: "ageMin must be ≤ ageMax", path: ["ageMin"] },
  );
export type TalentSearchQuery = z.infer<typeof TalentSearchQuery>;

// Round 4 set 3: showreel summary on a talent search row.
export const TalentSearchReel = z.object({
  // Whole seconds, rounded from the stored durationMs.
  durationSec: z.number().int().nonnegative().nullable(),
});
export type TalentSearchReel = z.infer<typeof TalentSearchReel>;

// Compact row shape for producer-side talent search results. Strictly
// smaller than TalentPublicView — drops bio (500 chars), the media
// gallery, full skills/languages/dialects arrays. The full profile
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
  lastActiveBucket: z.enum(["today", "this_week", "this_month", "older"]),
  verified: z.boolean(),
  // Cached reputation. Null avg until the first rating lands (count 0)
  // so clients can hide the stars instead of showing a fake 0.0.
  ratingAvg: z.number().nullable(),
  ratingCount: z.number().int(),
  // Round 4 set 3: the talent's active showreel, so a search tile can mark
  // "has a reel" and show its length. Null when there is no showreel video;
  // durationSec is null when the upload never reported a duration. Optional
  // on the wire so a client parsing rows from an older server still works.
  reel: TalentSearchReel.nullable().optional(),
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

export const TalentPublicView = z.object({
  id: z.string(),
  displayName: z.string(),
  stageName: z.string().nullable(),
  // Public share slug (onset.app/p/{slug}); null only for rows created
  // before the Phase 4 backfill ran (should not happen in practice).
  slug: z.string().nullable(),
  bio: z.string().nullable(),
  categories: z.array(z.enum(TalentCategoryValues)),
  skills: z.array(z.string()),
  // Structured picks [{skill, level?}] — canonical Arabic values. Bad
  // historical jsonb degrades to [] in the mapper, never 500s a profile.
  skillsDetailed: z.array(SkillPick),
  languages: z.array(z.string()),
  dialects: z.array(z.enum(DialectValues)),
  heightCm: z.number().int().nullable(),
  // Every audience: a casting attribute, not a health field. The producer
  // invite sheet reads it to flag roles cast for another gender.
  gender: z.enum(GenderValues),
  governorate: z.string(),
  city: z.string().nullable(),
  age: z.number().int().nullable(),
  ageBucket: z.string().nullable(),
  primaryPhotoUrl: z.string().url().nullable(),
  verified: z.boolean(),
  // ON-SET Phase 6 — government-ID verification. Non-null once a human
  // reviewer approved a NATIONAL_ID or PASSPORT submission.
  idVerifiedAt: z.string().datetime().nullable(),
  // Talent referral program: true once three people this talent invited
  // got ID-verified. A badge only; never used in search ranking.
  foundingTalent: z.boolean(),
  // Filled trust slots out of TRUST_LADDER_MAX (email, completeness,
  // guardian consent, government ID). Computed server-side by
  // buildVerifiedCount, the one table behind the number.
  verifiedCount: z.number().int().min(0).max(TRUST_LADDER_MAX),
  completeness: z.number().int().min(0).max(100),
  lastActiveBucket: z.enum(["today", "this_week", "this_month", "older"]),
  openToTravel: z.boolean(),
  // Cached reputation (see TalentSearchRow note on null semantics).
  ratingAvg: z.number().nullable(),
  ratingCount: z.number().int(),
  // Share of ratings scoring ≥4, 0–100. Null until ratingCount reaches
  // RATING_RECOMMEND_MIN_COUNT (a single 5-star must not read "100%").
  recommendPct: z.number().int().nullable(),
  // Ordered public gallery (IMAGE + VIDEO). Sorted by talent-controlled
  // position. Only present on single-profile reads — search rows never
  // carry it.
  media: z.array(MediaAssetView),
  // Ordered external profiles rendered as an icon row.
  socialLinks: z.array(SocialLink),
  // Self-added external credits (disclaimered section, newest first).
  externalCredits: z.array(ExternalCreditView),
  // Completeness v2: stable keys (shared/constants/completeness.ts) for
  // whatever the profile is still missing, ordered by weight desc.
  // Clients localize; unknown keys must be tolerated (forward-compat).
  // Owner only: [] for every other audience.
  missingItems: z.array(z.string()),
  // Phase 4 comp-card attributes — self-declared, public by product
  // decision (mirrors the prototype's public comp-card + spec grid).
  // weightKg: owner, admins and verified producers only; null otherwise.
  weightKg: z.number().int().nullable(),
  skinTone: z.enum(SkinToneValues).nullable(),
  clothingSize: z.enum(ClothingSizeValues).nullable(),
  shoeSizeEu: z.number().int().nullable(),
  hairColor: z.enum(HairColorValues).nullable(),
  hairTexture: z.enum(HairTextureValues).nullable(),
  hairLength: z.enum(HairLengthValues).nullable(),
  eyeColor: z.enum(EyeColorValues).nullable(),
  hasTattoo: z.boolean().nullable(),
  tattooLocation: z.string().nullable(),
  eyewear: z.enum(EyewearValues).nullable(),
  hasBraces: z.boolean().nullable(),
  isUnionMember: z.boolean().nullable(),
  hasPassport: z.boolean().nullable(),
  travelReadiness: z.enum(TravelReadinessValues).nullable(),
  fears: z.array(z.string()),
  lookChanges: z.array(z.string()),
  // Owner view only (profile phase B2): the keys are ABSENT for every other
  // audience, producers and admins included (they were null before).
  bloodType: z.enum(BloodTypeValues).nullable().optional(),
  maritalStatus: z.enum(MaritalStatusValues).nullable().optional(),
  educationLevel: z.enum(EducationLevelValues).nullable().optional(),
  allergies: z.string().nullable().optional(),
  scars: z.string().nullable(),
  // QA 2026-11-02: an admin hid this profile (reversible). Owner view only;
  // the keys are ABSENT for everyone else (N-6 allow-list), who cannot open
  // a hidden profile anyway.
  hiddenAt: z.string().datetime().nullable().optional(),
  hiddenReason: z.string().nullable().optional(),
  // Owner view only: the producer profile ids this talent blocked, for the
  // Blocked list and the thread Block/Unblock toggle. The key is ABSENT
  // (not empty) for every other audience — a producer must never learn
  // who else a talent blocked.
  blockedProducerIds: z.array(z.string()).optional(),
  // Owner view only (P-10 Share & visibility): who can see the profile, so
  // the screen opens on the current choice. ABSENT for every other audience.
  visibility: z.enum(ProfileVisibilityValues).optional(),
  // Owner view only (P-10): the stored privacy settings, so the switches open
  // on the current state. `hideAge` is the talent's own choice; minors' age is
  // hidden whatever it says, which `ageAlwaysHidden` tells the screen so it
  // can show the switch locked on. ABSENT for every other audience.
  hideAge: z.boolean().optional(),
  ageAlwaysHidden: z.boolean().optional(),
  locationPrecision: z.enum(LocationPrecisionValues).optional(),
  // Owner view only (round 4 set 3, decision 5): the one-time prompts to
  // show, at most one per session, the app's choice. MODELING_KIND while the
  // categories hold MODEL; VOICE_ACTING_BACK for talents flagged at the
  // release who still lack VOICE_OVER. Each is one-time: once answered (a
  // categories write that resolves it) or dismissed
  // (POST /v1/talents/me/prompts/:prompt/dismiss) it never comes back, even
  // if a later write brings MODEL back or drops VOICE_OVER. ABSENT for every
  // other audience; a missing key also means a pre-set-3 server.
  pendingPrompts: z.array(z.enum(TalentPromptValues)).optional(),
  // Talent profile phase (B5): has the viewing producer saved this talent?
  // Present (true or false) only when the viewer is a producer; ABSENT for
  // the owner, anonymous readers, other talents and admins.
  saved: z.boolean().optional(),
});
export type TalentPublicView = z.infer<typeof TalentPublicView>;

/** `:prompt` of POST /v1/talents/me/prompts/:prompt/dismiss. */
export const TalentPromptParam = z.enum(TalentPromptValues);
