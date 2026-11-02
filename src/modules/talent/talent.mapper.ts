import type { ExternalCredit, MediaAsset, TalentProfile } from "@prisma/client";

import type {
  Dialect,
  ExternalCreditView,
  Gender,
  MediaAssetView,
  MediaKind,
  ShotType,
  TalentPublicView,
  TalentSearchRow,
  VoiceSample,
} from "@shared";
import { normalizeTalentCategories, SkillPick, SocialLink } from "@shared";

import { ageBucketOf, ageFromDob } from "./helpers/age";
import { computeCompleteness } from "./helpers/completeness";
import { lastActiveBucket } from "./helpers/last-active";
import { buildVerifiedCount } from "./helpers/verified-count";

export type TalentWithMedia = TalentProfile & {
  mediaAssets?: MediaAsset[];
  externalCredits?: ExternalCredit[];
};

/** Explicit field mapping — never spread the Prisma row into the view. */
export function toExternalCreditView(
  credit: ExternalCredit,
): ExternalCreditView {
  return {
    id: credit.id,
    title: credit.title,
    url: credit.url ?? null,
    year: credit.year ?? null,
    client: credit.client ?? null,
    note: credit.note ?? null,
  };
}

// Comp-card fields that are NOT safe to hand an unauthenticated caller.
// Health data (bloodType, allergies) is special-category under Egypt's PDPL
// 151/2020; scars + tattooLocation are body-identifying marks; fears,
// maritalStatus and educationLevel are personal circumstances the casting
// use case does not need in public. All of them stay fully readable and
// editable by the owner (the hub sends `viewerIsOwner`), and nothing here
// changes the view's SHAPE — the fields are emitted as null/[] so existing
// clients keep parsing the same schema.
const PRIVATE_ATTRIBUTE_NULLS = {
  bloodType: null,
  allergies: null,
  scars: null,
  tattooLocation: null,
  maritalStatus: null,
  educationLevel: null,
} as const;

/**
 * Who is looking (QA 2026-11-02):
 *   - OWNER   — everything.
 *   - CASTING — a producer past the block + search-lock gates, or an admin:
 *               the comp card without the private attributes above. Social
 *               links (off-platform contact) only with `revealContact`.
 *   - PUBLIC  — anonymous share links and other talents: CASTING minus
 *               weight and social links. A producer who drops their token to
 *               get round a block or the search lock lands here.
 * Fields are nulled, never removed, so every audience parses one schema.
 * The one exception is the optional `blockedProducerIds`, which only the
 * owner view carries at all.
 */
export type TalentViewAudience = "OWNER" | "CASTING" | "PUBLIC";

export function toTalentPublicView(
  talent: TalentWithMedia,
  opts: {
    verified?: boolean;
    /** @deprecated Use `audience: "OWNER"`. */
    viewerIsOwner?: boolean;
    audience?: TalentViewAudience;
    revealContact?: boolean;
  } = {},
): TalentPublicView {
  const audience: TalentViewAudience = opts.viewerIsOwner
    ? "OWNER"
    : (opts.audience ?? "CASTING");
  const isOwner = audience === "OWNER";
  const showContact =
    isOwner || (audience === "CASTING" && opts.revealContact === true);
  const hideAge = talent.hideAge || talent.isMinor;
  const age = hideAge ? null : ageFromDob(talent.dob);
  const ageBucket = age === null ? null : ageBucketOf(age);
  const assets = (talent.mediaAssets ?? []).filter((m) => m.deletedAt === null);
  const primary = assets.find((m) => m.isPrimary && m.kind === "IMAGE");
  const city = talent.locationPrecision === "GOVERNORATE" ? null : talent.city;

  // Active AUDIO assets with a dialect tag become voiceSamples. Newest-first
  // so the latest take wins if a dialect somehow has multiple active rows
  // (the createAndEnforcePrimary trigger should keep this to one each).
  const voiceSamples: VoiceSample[] = assets
    .filter(
      (m): m is MediaAsset & { dialect: string } =>
        m.kind === "AUDIO" && !!m.dialect,
    )
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((m) => ({
      dialect: m.dialect as Dialect,
      url: m.url,
      durationMs: m.durationMs ?? null,
    }));

  // Public gallery: IMAGE + VIDEO in talent-controlled order. Explicit
  // field mapping (never spread the Prisma row); AUDIO stays out — it is
  // exposed via voiceSamples above.
  const media: MediaAssetView[] = assets
    .filter((m) => m.kind === "IMAGE" || m.kind === "VIDEO")
    .sort(
      (a, b) =>
        a.position - b.position ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    )
    .map((m) => ({
      id: m.id,
      kind: m.kind as MediaKind,
      url: m.url,
      thumbUrl: m.thumbUrl ?? null,
      durationMs: m.durationMs ?? null,
      sizeBytes: m.sizeBytes ?? null,
      mimeType: m.mimeType ?? null,
      isPrimary: m.isPrimary,
      isShowreel: m.isShowreel,
      dialect: null,
      shotType: (m.shotType as ShotType | null) ?? null,
      capturedAt: m.capturedAt?.toISOString() ?? null,
      createdAt: m.createdAt.toISOString(),
    }));

  // socialLinks is a jsonb column — validate on read so a malformed
  // historical row degrades to an empty icon row instead of a 500.
  const socialLinks = SocialLink.array().safeParse(talent.socialLinks);

  // skillsDetailed is a jsonb column — same degrade-to-empty policy as
  // socialLinks (bad historical rows must never 500 a profile read).
  const skillsDetailed = SkillPick.array().safeParse(talent.skillsDetailed);

  // missingItems is computed fresh at read time from the same talent +
  // assets this mapper already received (the stored `completeness` score
  // is what the write paths persisted — the two can briefly drift until
  // the next write, which is the accepted Phase 4 trade).
  const { missingItems } = computeCompleteness(
    talent,
    talent.mediaAssets ?? [],
  );

  // Self-added external credits, newest first. The relation is only
  // loaded on single-profile reads — tolerate undefined (create path,
  // search rows) as an empty list.
  const externalCredits = (talent.externalCredits ?? [])
    .slice()
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map(toExternalCreditView);

  return {
    id: talent.id,
    displayName: talent.displayName,
    stageName: talent.stageName ?? null,
    slug: talent.slug ?? null,
    bio: talent.bio ?? null,
    // Defensive canonical mapping (legacy PG values → ON-SET six).
    categories: normalizeTalentCategories(talent.categories),
    skills: talent.skills,
    skillsDetailed: skillsDetailed.success ? skillsDetailed.data : [],
    languages: talent.languages,
    dialects: talent.dialects as Dialect[],
    voiceSamples,
    heightCm: talent.heightCm ?? null,
    gender: talent.gender as Gender,
    governorate: talent.governorate,
    city,
    age,
    ageBucket,
    primaryPhotoUrl: primary?.url ?? null,
    verified: opts.verified ?? false,
    idVerifiedAt: talent.idVerifiedAt
      ? talent.idVerifiedAt.toISOString()
      : null,
    // Computed, never stored: the ladder must reflect the profile as it is
    // right now. The frozen copy on a self-tape slate is the deliberate
    // exception — see tape/helpers/slate.ts.
    verifiedCount: buildVerifiedCount({
      completeness: talent.completeness,
      isMinor: talent.isMinor,
      guardianConsentStatus: talent.guardianConsentStatus,
      idVerifiedAt: talent.idVerifiedAt,
    }),
    completeness: talent.completeness,
    lastActiveBucket: lastActiveBucket(talent.lastActiveAt),
    openToTravel: talent.openToTravel,
    media,
    socialLinks: showContact && socialLinks.success ? socialLinks.data : [],
    // Null until the first rating so clients hide stars, not show 0.0.
    ratingAvg: talent.ratingCount > 0 ? talent.ratingAvg : null,
    ratingCount: talent.ratingCount,
    recommendPct: talent.ratingRecommendPct ?? null,
    externalCredits,
    missingItems,
    // Comp-card attributes (self-declared, public by product decision).
    weightKg: audience === "PUBLIC" ? null : (talent.weightKg ?? null),
    skinTone: talent.skinTone ?? null,
    clothingSize: talent.clothingSize ?? null,
    shoeSizeEu: talent.shoeSizeEu ?? null,
    hairColor: talent.hairColor ?? null,
    hairTexture: talent.hairTexture ?? null,
    hairLength: talent.hairLength ?? null,
    eyeColor: talent.eyeColor ?? null,
    hasTattoo: talent.hasTattoo ?? null,
    eyewear: talent.eyewear ?? null,
    hasBraces: talent.hasBraces ?? null,
    isUnionMember: talent.isUnionMember ?? null,
    hasPassport: talent.hasPassport ?? null,
    travelReadiness: talent.travelReadiness ?? null,
    lookChanges: talent.lookChanges,
    // Owner sees everything; everyone else gets the redacted shape.
    ...(isOwner
      ? {
          bloodType: talent.bloodType ?? null,
          allergies: talent.allergies ?? null,
          scars: talent.scars ?? null,
          // Body location is only meaningful with the tattoo flag on —
          // a retracted tattoo must not leave its location behind.
          tattooLocation: talent.hasTattoo
            ? (talent.tattooLocation ?? null)
            : null,
          maritalStatus: talent.maritalStatus ?? null,
          educationLevel: talent.educationLevel ?? null,
          fears: talent.fears,
          hiddenAt: talent.hiddenAt?.toISOString() ?? null,
          hiddenReason: talent.hiddenReason ?? null,
          blockedProducerIds: [...talent.blockedProducers],
        }
      : {
          ...PRIVATE_ATTRIBUTE_NULLS,
          fears: [],
          hiddenAt: null,
          hiddenReason: null,
        }),
  };
}

/**
 * Compact projection for the producer-side talent search list. Strictly
 * smaller than TalentPublicView — drops bio, voiceSamples, full skills /
 * languages / dialects arrays, and completeness. Privacy invariants
 * (city masking, age bucketing, hide-for-minor) are identical to the
 * public view.
 */
export function toTalentSearchRow(
  talent: TalentWithMedia,
  opts: { verified?: boolean } = {},
): TalentSearchRow {
  const hideAge = talent.hideAge || talent.isMinor;
  const age = hideAge ? null : ageFromDob(talent.dob);
  const ageBucket = age === null ? null : ageBucketOf(age);
  const assets = (talent.mediaAssets ?? []).filter((m) => m.deletedAt === null);
  const primary = assets.find((m) => m.isPrimary && m.kind === "IMAGE");
  const city = talent.locationPrecision === "GOVERNORATE" ? null : talent.city;
  return {
    id: talent.id,
    displayName: talent.displayName,
    // Grid tiles render small — serve the thumbnail when one exists and
    // keep the full-size URL as fallback for legacy rows without thumbs.
    primaryPhotoUrl: primary?.thumbUrl ?? primary?.url ?? null,
    // Defensive canonical mapping (legacy PG values → ON-SET six).
    categories: normalizeTalentCategories(talent.categories),
    ageBucket,
    governorate: talent.governorate,
    city,
    heightCm: talent.heightCm ?? null,
    lastActiveBucket: lastActiveBucket(talent.lastActiveAt),
    verified: opts.verified ?? false,
    ratingAvg: talent.ratingCount > 0 ? talent.ratingAvg : null,
    ratingCount: talent.ratingCount,
  };
}
