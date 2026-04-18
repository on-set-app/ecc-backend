import type { MediaAsset, TalentProfile } from '@prisma/client';

import type { Dialect, TalentCategory, TalentPublicView } from '@shared';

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
  const primary = (talent.mediaAssets ?? []).find((m) => m.isPrimary && m.kind === 'IMAGE');
  const city = talent.locationPrecision === 'GOVERNORATE' ? null : talent.city;

  return {
    id: talent.id,
    displayName: talent.displayName,
    bio: talent.bio ?? null,
    categories: talent.categories as TalentCategory[],
    skills: talent.skills,
    languages: talent.languages,
    dialects: talent.dialects as Dialect[],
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
