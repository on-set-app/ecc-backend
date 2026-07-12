import type { MediaAsset, TalentProfile } from '@prisma/client';

import type {
  Dialect,
  TalentCategory,
  TalentPublicView,
  TalentSearchRow,
  VoiceSample,
} from '@shared';

import { ageBucketOf, ageFromDob } from './helpers/age';
import { lastActiveBucket } from './helpers/last-active';

export type TalentWithMedia = TalentProfile & { mediaAssets?: MediaAsset[] };

export function toTalentPublicView(
  talent: TalentWithMedia,
  opts: { verified?: boolean } = {},
): TalentPublicView {
  const hideAge = talent.hideAge || talent.isMinor;
  const age = hideAge ? null : ageFromDob(talent.dob);
  const ageBucket = age === null ? null : ageBucketOf(age);
  const assets = (talent.mediaAssets ?? []).filter((m) => m.deletedAt === null);
  const primary = assets.find((m) => m.isPrimary && m.kind === 'IMAGE');
  const city = talent.locationPrecision === 'GOVERNORATE' ? null : talent.city;

  // Active AUDIO assets with a dialect tag become voiceSamples. Newest-first
  // so the latest take wins if a dialect somehow has multiple active rows
  // (the createAndEnforcePrimary trigger should keep this to one each).
  const voiceSamples: VoiceSample[] = assets
    .filter((m): m is MediaAsset & { dialect: string } => m.kind === 'AUDIO' && !!m.dialect)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((m) => ({
      dialect: m.dialect as Dialect,
      url: m.url,
      durationMs: m.durationMs ?? null,
    }));

  return {
    id: talent.id,
    displayName: talent.displayName,
    bio: talent.bio ?? null,
    categories: talent.categories as TalentCategory[],
    skills: talent.skills,
    languages: talent.languages,
    dialects: talent.dialects as Dialect[],
    voiceSamples,
    heightCm: talent.heightCm ?? null,
    governorate: talent.governorate,
    city,
    age,
    ageBucket,
    primaryPhotoUrl: primary?.url ?? null,
    verified: opts.verified ?? false,
    completeness: talent.completeness,
    lastActiveBucket: lastActiveBucket(talent.lastActiveAt),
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
  const primary = assets.find((m) => m.isPrimary && m.kind === 'IMAGE');
  const city = talent.locationPrecision === 'GOVERNORATE' ? null : talent.city;
  return {
    id: talent.id,
    displayName: talent.displayName,
    primaryPhotoUrl: primary?.url ?? null,
    categories: talent.categories as TalentCategory[],
    ageBucket,
    governorate: talent.governorate,
    city,
    heightCm: talent.heightCm ?? null,
    lastActiveBucket: lastActiveBucket(talent.lastActiveAt),
    verified: opts.verified ?? false,
  };
}
