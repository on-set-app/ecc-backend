import type { ExternalCredit, MediaAsset, TalentProfile } from "@prisma/client";

import type {
  AvailabilityStatus,
  AvailabilityStatusInput,
  BlockedProducerView,
  Dialect,
  ExternalCreditView,
  MediaAssetView,
  RecentBrandView,
  TalentPublicView,
  TalentSearchReel,
  TalentSearchRow,
} from "@shared";
import {
  addCalendarDays,
  computeReadiness,
  genderIdentityOf,
  genderOf,
  isRecentBrandMonth,
  normalizeTalentCategories,
  RecentBrandEntry,
  SkillPick,
  SocialLink,
  tabReadyOf,
  toPlatformDay,
  TrainingEntry,
} from "@shared";

import { isGuardianManaged } from "../guardian/minor-reach";
import { toMediaAssetView } from "../media/media.mapper";

import { ageBucketOf, ageFromDob } from "./helpers/age";
import { computeCompleteness } from "./helpers/completeness";
import { lastActiveBucket } from "./helpers/last-active";
import { pendingTalentPrompts } from "./helpers/pending-prompts";
import { parseSectionsSavedAt, readinessInputOf } from "./helpers/readiness";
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
    // Design profile fields.
    projectTypeKey: credit.projectTypeKey ?? null,
    billing: credit.billing ?? null,
  };
}

/**
 * Who is looking (QA 2026-11-02):
 *   - OWNER   — everything.
 *   - CASTING — a producer past the block + search-lock gates, or an admin.
 *               Weight only with `revealWeight` (verified producers and
 *               admins: wardrobe and casting need it); social links
 *               (off-platform contact) only with `revealContact`.
 *   - PUBLIC  — anonymous share links and other talents. A producer who
 *               drops their token to get round a block or the search lock
 *               lands here.
 * Neither non-owner view carries bloodType, allergies, maritalStatus or
 * educationLevel at all (profile phase B2): see ownerOnlyEmpty.
 */
export type TalentViewAudience = "OWNER" | "CASTING" | "PUBLIC";

/**
 * N-6: the non-owner views are an ALLOW-LIST of the owner view, never the
 * owner view with fields filtered out — a column added to the profile
 * reaches producers or the public only once someone adds it here.
 */
const SHARED_KEYS = [
  "id",
  "displayName",
  "stageName",
  "slug",
  "bio",
  "categories",
  "skills",
  "skillsDetailed",
  "languages",
  "dialects",
  "heightCm",
  // Every audience: a casting attribute, not a health field.
  "gender",
  // UX phase B3a: the new gender list, with gender.
  "genderIdentity",
  "governorate",
  "city",
  "age",
  "ageBucket",
  "primaryPhotoUrl",
  "verified",
  "idVerifiedAt",
  "foundingTalent",
  "verifiedCount",
  "completeness",
  "lastActiveBucket",
  "openToTravel",
  "ratingAvg",
  "ratingCount",
  "recommendPct",
  "media",
  "externalCredits",
  // Comp-card attributes (self-declared, public by product decision).
  "skinTone",
  "clothingSize",
  "shoeSizeEu",
  "hairColor",
  "hairTexture",
  "hairLength",
  "eyeColor",
  "hasTattoo",
  "eyewear",
  "hasBraces",
  "isUnionMember",
  "hasPassport",
  "travelReadiness",
  // UX phase B3a: shared like travelReadiness and clothingSize.
  "travelGovernorates",
  "build",
  "lookChanges",
  // Talent profile phase (B1). recentBrands is not here: everyone but the
  // owner gets the filtered list (recentBrandsForOthers); chest / waist /
  // hips follow weightKg.
  "playingAgeMin",
  "playingAgeMax",
  "training",
  "notOpenTo",
  "availabilityStatus",
  "busyUntil",
  // UX phase B3a: with availabilityStatus.
  "availableFrom",
  // UX phase B3b: the voice sample goes wherever the gallery goes; the top
  // size goes wherever clothingSize goes.
  "voiceSample",
  "topSize",
  // Design profile fields: casting attributes like eyeColor. nationality is
  // not here: casting viewers only (toTalentPublicView).
  "facialHair",
  "remoteWork",
  "workSchedule",
  "actingExperience",
  "commercialExperience",
  "modelingExperience",
  "specializations",
  "actingGenres",
  "rolePreferences",
  "modelingPreferences",
  "onCameraSpeaking",
  "preferredIndustries",
  "contentTypes",
] as const satisfies readonly (keyof TalentPublicView)[];

/**
 * Keys the mobile schema requires on every view but only the owner sees
 * filled: emitted empty so every audience parses one schema. scars +
 * tattooLocation are body-identifying marks; fears are personal
 * circumstances casting does not need; missingItems is the owner's own
 * to-do list; weightKg and socialLinks are filled in toTalentPublicView
 * for the casting viewers who may see them.
 *
 * Owner-only keys the schema marks optional are left out altogether, so a
 * producer's payload never even names them: health data (bloodType,
 * allergies — special-category under Egypt's PDPL 151/2020), maritalStatus
 * and educationLevel (personal circumstances casting does not need; profile
 * phase B2 stopped sending them as null), and hiddenAt, hiddenReason,
 * blockedProducerIds, pendingPrompts, ….
 */
type OwnerOnlyEmptyKey =
  | "scars"
  | "tattooLocation"
  | "fears"
  | "missingItems"
  | "weightKg"
  | "socialLinks";

function ownerOnlyEmpty(): Pick<TalentPublicView, OwnerOnlyEmptyKey> {
  return {
    scars: null,
    tattooLocation: null,
    fears: [],
    missingItems: [],
    weightKg: null,
    socialLinks: [],
  };
}

/**
 * Talent profile phase (B1): the recent brands every view shows, the stored
 * entries from the last RECENT_BRANDS_WINDOW_MONTHS months (Cairo calendar).
 * Older entries are hidden from the owner too, so a list the app reads and
 * sends back never carries them (a write drops them anyway).
 */
function recentBrandsInWindow(
  entries: readonly RecentBrandEntry[],
  now: Date,
): RecentBrandEntry[] {
  const currentMonth = toPlatformDay(now).slice(0, 7);
  return entries.filter((entry) =>
    isRecentBrandMonth(entry.month, currentMonth),
  );
}

/**
 * Talent profile phase (B1): the owner's in-window list as everyone else
 * sees it: the brand only where the talent chose to show it, and no
 * showBrand key.
 */
function recentBrandsForOthers(
  entries: readonly RecentBrandView[],
): RecentBrandView[] {
  return entries.map((entry) => ({
    category: entry.category,
    month: entry.month,
    brand: entry.showBrand === true ? entry.brand : null,
  }));
}

/** The effective availability a view carries (UX phase B3a). */
export interface EffectiveAvailability {
  availabilityStatus: AvailabilityStatus;
  availableFrom: string | null;
  /** Kept for old builds: the day before availableFrom, or null. */
  busyUntil: string | null;
}

/**
 * The availability as of `now` (Cairo calendar days), on the new list (no
 * shipped build reads this key). UX phase B3a: a stored old value reads as
 * the mapping table maps it (BUSY through D: NOT_AVAILABLE from D + 1, or
 * OPEN once D has passed; NOT_LOOKING: NOT_AVAILABLE, no date). An
 * availableFrom day that has come reads OPEN with no date, as does a day
 * next to any other status.
 */
export function effectiveAvailability(
  status: AvailabilityStatusInput | null | undefined,
  busyUntil: Date | null | undefined,
  availableFrom: Date | null | undefined,
  now: Date,
): EffectiveAvailability {
  const today = toPlatformDay(now);
  const open: EffectiveAvailability = {
    availabilityStatus: "OPEN",
    availableFrom: null,
    busyUntil: null,
  };
  const until = (from: string | null): EffectiveAvailability => ({
    availabilityStatus: "NOT_AVAILABLE",
    availableFrom: from,
    busyUntil: from === null ? null : addCalendarDays(from, -1),
  });
  if (status === "BUSY") {
    const day = busyUntil ? busyUntil.toISOString().slice(0, 10) : null;
    return day !== null && day >= today ? until(addCalendarDays(day, 1)) : open;
  }
  if (status === "NOT_LOOKING") return until(null);
  if (status === "LIMITED" || status === "NOT_AVAILABLE") {
    const day = availableFrom ? availableFrom.toISOString().slice(0, 10) : null;
    if (day !== null && day <= today) return open;
    return {
      availabilityStatus: status,
      availableFrom: day,
      busyUntil: day === null ? null : addCalendarDays(day, -1),
    };
  }
  return open;
}

function pickShared(
  view: TalentPublicView,
): Pick<TalentPublicView, (typeof SHARED_KEYS)[number]> {
  const out: Partial<TalentPublicView> = {};
  for (const key of SHARED_KEYS) {
    (out as Record<string, unknown>)[key] = view[key];
  }
  return out as Pick<TalentPublicView, (typeof SHARED_KEYS)[number]>;
}

export function toTalentPublicView(
  talent: TalentWithMedia,
  opts: {
    verified?: boolean;
    /** @deprecated Use `audience: "OWNER"`. */
    viewerIsOwner?: boolean;
    audience?: TalentViewAudience;
    revealContact?: boolean;
    /**
     * CASTING only: verified producers and admins see weight, and (B1)
     * chest / waist / hips, and (UX phase B3b) inseam and shoulders.
     */
    revealWeight?: boolean;
    /** The clock for availability and the recent-brands window (tests). */
    now?: Date;
    /**
     * OWNER only (B4): the talent's external plus On-Set credits. With it
     * the owner view carries the live `readiness`; the row alone cannot
     * count COMPLETED bookings (TalentService.ownerView supplies it).
     */
    creditCount?: number;
  } = {},
): TalentPublicView {
  const audience: TalentViewAudience = opts.viewerIsOwner
    ? "OWNER"
    : (opts.audience ?? "CASTING");
  const now = opts.now ?? new Date();
  const owner = toOwnerView(talent, opts.verified ?? false, now);
  // UX phase B7: a guardian-managed profile says so to its owner and to
  // casting audiences; only the owner sees the guardian's name and state.
  const guardianManaged = isGuardianManaged(talent);
  if (audience === "OWNER") {
    const ownerGuardian = guardianManaged
      ? {
          guardianManaged: true as const,
          guardianName: talent.guardianName ?? "",
          ...(talent.guardianConsentStatus !== null && {
            guardianConsentStatus: talent.guardianConsentStatus,
          }),
        }
      : {};
    if (opts.creditCount === undefined) return { ...owner, ...ownerGuardian };
    return {
      ...owner,
      readiness: computeReadiness(
        readinessInputOf(talent, talent.mediaAssets ?? [], opts.creditCount),
      ),
      ...ownerGuardian,
    };
  }
  const casting = audience === "CASTING";
  const revealBody = casting && opts.revealWeight === true;
  return {
    ...(casting && guardianManaged && { guardianManaged: true as const }),
    ...ownerOnlyEmpty(),
    socialLinks:
      casting && opts.revealContact === true ? owner.socialLinks : [],
    weightKg: revealBody ? owner.weightKg : null,
    chestCm: revealBody ? (owner.chestCm ?? null) : null,
    waistCm: revealBody ? (owner.waistCm ?? null) : null,
    hipsCm: revealBody ? (owner.hipsCm ?? null) : null,
    // UX phase B3b: the chest / waist / hips rule.
    inseamCm: revealBody ? (owner.inseamCm ?? null) : null,
    shouldersCm: revealBody ? (owner.shouldersCm ?? null) : null,
    // Design profile fields: producers past the gates and admins only.
    nationality: casting ? (owner.nationality ?? null) : null,
    recentBrands: recentBrandsForOthers(owner.recentBrands ?? []),
    // B4: producers and admins see ready-per-tab from the stored readiness
    // (a ranking signal, so not on the PUBLIC view).
    ...(casting && {
      tabReady: tabReadyOf(owner.categories, talent.readyTabs),
    }),
    ...pickShared(owner),
  };
}

/** Everything the talent can see about themselves. */
function toOwnerView(
  talent: TalentWithMedia,
  verified: boolean,
  now: Date,
): TalentPublicView {
  const hideAge = talent.hideAge || talent.isMinor;
  const age = hideAge ? null : ageFromDob(talent.dob);
  const ageBucket = age === null ? null : ageBucketOf(age);
  const assets = (talent.mediaAssets ?? []).filter((m) => m.deletedAt === null);
  const primary = assets.find((m) => m.isPrimary && m.kind === "IMAGE");
  const city = talent.locationPrecision === "GOVERNORATE" ? null : talent.city;

  // Public gallery: IMAGE + VIDEO in talent-controlled order. Explicit
  // field mapping (never spread the Prisma row). The kind filter keeps the
  // AUDIO voice sample (UX phase B3b) out: builds that know only IMAGE and
  // VIDEO read this list.
  const media: MediaAssetView[] = assets
    .filter((m) => m.kind === "IMAGE" || m.kind === "VIDEO")
    .sort(
      (a, b) =>
        a.position - b.position ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    )
    .map(toMediaAssetView);

  // UX phase B3b: the voice sample, never part of the gallery above. A
  // partial unique index keeps one live one; the newest wins anyway. A live
  // AUDIO row with a dialect is a retired sample (production round 3), never
  // the voice sample.
  const voice = assets
    .filter((m) => m.kind === "AUDIO" && m.dialect === null)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];

  // socialLinks is a jsonb column — validate on read so a malformed
  // historical row degrades to an empty icon row instead of a 500.
  const socialLinks = SocialLink.array().safeParse(talent.socialLinks);

  // skillsDetailed is a jsonb column — same degrade-to-empty policy as
  // socialLinks (bad historical rows must never 500 a profile read).
  const skillsDetailed = SkillPick.array().safeParse(talent.skillsDetailed);

  // B1: training and recentBrands are jsonb too — same policy.
  const training = TrainingEntry.array().safeParse(talent.training);
  const recentBrands = RecentBrandEntry.array().safeParse(talent.recentBrands);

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
    heightCm: talent.heightCm ?? null,
    // UX phase B3a: `gender` keeps the list shipped builds know (they send
    // it back on save); the new list is genderIdentity.
    gender: genderOf(talent.gender),
    genderIdentity: genderIdentityOf(talent.gender),
    governorate: talent.governorate,
    city,
    age,
    ageBucket,
    primaryPhotoUrl: primary?.url ?? null,
    verified,
    idVerifiedAt: talent.idVerifiedAt
      ? talent.idVerifiedAt.toISOString()
      : null,
    foundingTalent: talent.foundingTalentAt != null,
    // Computed, never stored: the ladder must reflect the profile as it is
    // right now.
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
    socialLinks: socialLinks.success ? socialLinks.data : [],
    // Null until the first rating so clients hide stars, not show 0.0.
    ratingAvg: talent.ratingCount > 0 ? talent.ratingAvg : null,
    ratingCount: talent.ratingCount,
    recommendPct: talent.ratingRecommendPct ?? null,
    externalCredits,
    missingItems,
    weightKg: talent.weightKg ?? null,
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
    // UX phase B3a: as stored (shipped builds know INTERNATIONAL).
    travelReadiness: talent.travelReadiness ?? null,
    // UX phase B3a.
    travelGovernorates: [...(talent.travelGovernorates ?? [])],
    build: talent.build ?? null,
    lookChanges: talent.lookChanges,
    bloodType: talent.bloodType ?? null,
    allergies: talent.allergies ?? null,
    scars: talent.scars ?? null,
    // Body location is only meaningful with the tattoo flag on — a
    // retracted tattoo must not leave its location behind.
    tattooLocation: talent.hasTattoo ? (talent.tattooLocation ?? null) : null,
    maritalStatus: talent.maritalStatus ?? null,
    educationLevel: talent.educationLevel ?? null,
    fears: talent.fears,
    // Talent profile phase (B1).
    playingAgeMin: talent.playingAgeMin ?? null,
    playingAgeMax: talent.playingAgeMax ?? null,
    training: training.success ? training.data : [],
    // The in-window entries, with showBrand: the owner's own list.
    recentBrands: recentBrands.success
      ? recentBrandsInWindow(recentBrands.data, now)
      : [],
    notOpenTo: [...(talent.notOpenTo ?? [])],
    chestCm: talent.chestCm ?? null,
    waistCm: talent.waistCm ?? null,
    hipsCm: talent.hipsCm ?? null,
    // UX phase B3b.
    inseamCm: talent.inseamCm ?? null,
    shouldersCm: talent.shouldersCm ?? null,
    topSize: talent.topSize ?? null,
    voiceSample: voice ? toMediaAssetView(voice) : null,
    // Design profile fields.
    nationality: talent.nationality ?? null,
    facialHair: talent.facialHair ?? null,
    remoteWork: talent.remoteWork ?? null,
    workSchedule: talent.workSchedule ?? null,
    actingExperience: talent.actingExperience ?? null,
    commercialExperience: talent.commercialExperience ?? null,
    modelingExperience: talent.modelingExperience ?? null,
    specializations: [...(talent.specializations ?? [])],
    actingGenres: [...(talent.actingGenres ?? [])],
    rolePreferences: [...(talent.rolePreferences ?? [])],
    modelingPreferences: [...(talent.modelingPreferences ?? [])],
    onCameraSpeaking: talent.onCameraSpeaking ?? null,
    preferredIndustries: [...(talent.preferredIndustries ?? [])],
    contentTypes: [...(talent.contentTypes ?? [])],
    ...effectiveAvailability(
      talent.availabilityStatus,
      talent.busyUntil,
      talent.availableFrom,
      now,
    ),
    // Talent profile phase (B4): owner only (not in SHARED_KEYS).
    sectionsSavedAt: parseSectionsSavedAt(talent.sectionsSavedAt),
    hiddenAt: talent.hiddenAt?.toISOString() ?? null,
    hiddenReason: talent.hiddenReason ?? null,
    blockedProducerIds: [...talent.blockedProducers],
    // UX phase B3a: as stored (shipped builds know APPLICATIONS_ONLY).
    visibility: talent.visibility,
    hideAge: talent.hideAge,
    ageAlwaysHidden: talent.isMinor,
    locationPrecision: talent.locationPrecision,
    // Round 4 set 3: computed fresh, so an answered prompt clears itself.
    pendingPrompts: pendingTalentPrompts(talent),
  };
}

/** The producer columns a Blocked accounts row shows — never contact data. */
export interface BlockedProducerRow {
  id: string;
  companyName: string;
  companyType: string;
  logoUrl: string | null;
  verified: boolean;
}

/** Explicit field mapping for GET /v1/talents/me/blocks. */
export function toBlockedProducerView(
  producer: BlockedProducerRow,
): BlockedProducerView {
  return {
    producerId: producer.id,
    companyName: producer.companyName,
    companyType: producer.companyType,
    logoUrl: producer.logoUrl ?? null,
    verified: producer.verified,
  };
}

/**
 * Compact projection for the producer-side talent search list. Strictly
 * smaller than TalentPublicView — drops bio, the gallery, full skills /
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
  // Defensive canonical mapping (legacy PG values → ON-SET six).
  const categories = normalizeTalentCategories(talent.categories);
  return {
    id: talent.id,
    displayName: talent.displayName,
    // Grid tiles render small — serve the thumbnail when one exists and
    // keep the full-size URL as fallback for legacy rows without thumbs.
    primaryPhotoUrl: primary?.thumbUrl ?? primary?.url ?? null,
    categories,
    ageBucket,
    governorate: talent.governorate,
    city,
    heightCm: talent.heightCm ?? null,
    lastActiveBucket: lastActiveBucket(talent.lastActiveAt),
    verified: opts.verified ?? false,
    ratingAvg: talent.ratingCount > 0 ? talent.ratingAvg : null,
    ratingCount: talent.ratingCount,
    reel: toSearchReel(assets),
    // Talent profile phase (B4): from the stored readiness.
    tabReady: tabReadyOf(categories, talent.readyTabs),
    // UX phase B7
    ...(isGuardianManaged(talent) && { guardianManaged: true as const }),
  };
}

/**
 * Round 4 set 3: the active showreel (a live VIDEO flagged isShowreel; the
 * partial unique index keeps it to one), reduced to its length in whole
 * seconds. Null when the talent has no showreel.
 */
function toSearchReel(assets: readonly MediaAsset[]): TalentSearchReel | null {
  const reel = assets.find(
    (m) => m.isShowreel && m.kind === "VIDEO" && m.deletedAt === null,
  );
  if (!reel) return null;
  return {
    durationSec:
      reel.durationMs === null || reel.durationMs < 0
        ? null
        : Math.round(reel.durationMs / 1000),
  };
}
