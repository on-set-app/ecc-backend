import { type TapeSlateSnapshot } from '@shared';

import { ageFromDob } from '../../talent/helpers/age';
import { buildVerifiedCount } from '../../talent/helpers/verified-count';

// =============================================================================
// Auto-slate (ON-SET Phase 5).
// -----------------------------------------------------------------------------
// The slate is the card rendered above the tape player: who this person was
// on the day they taped. It is frozen at submit — later profile edits must
// never rewrite a slate that a producer has already watched, because the
// slate is evidence, not a live view.
//
// Two rules that are easy to get wrong:
//
//  1. The slate honours the SAME privacy invariants as the public profile.
//     A minor's age is hidden platform-wide and a talent who chose
//     GOVERNORATE precision has not agreed to publish their city. Having an
//     application open with a producer does not waive either.
//
//  2. verifiedCount counts only what the platform has actually checked. The
//     ladder itself lives in talent/helpers/verified-count.ts so that this
//     card and the badge on a profile can never disagree. Phase 6 made slot
//     4 (government ID) reachable.
//
//  3. Freezing cuts both ways. A talent who gets ID-verified AFTER sending a
//     tape keeps the count they had that day — the slate is what was true
//     when they taped, and back-dating a trust claim onto old evidence is
//     exactly the kind of quiet rewrite rule 1 exists to prevent.
// =============================================================================

/** Minimum talent shape the slate needs. */
export interface SlateTalent {
  readonly displayName: string;
  readonly dob: Date;
  readonly city: string;
  readonly heightCm: number | null;
  readonly hideAge: boolean;
  readonly isMinor: boolean;
  readonly locationPrecision: string;
  readonly completeness: number;
  readonly guardianConsentStatus: string | null;
  readonly idVerifiedAt: Date | null;
}

export function buildSlateSnapshot(
  talent: SlateTalent,
  creditsCount: number,
  now: Date = new Date(),
): TapeSlateSnapshot {
  // Identical invariant to toTalentPublicView: minors never expose an age.
  const hideAge = talent.hideAge || talent.isMinor;
  const city =
    talent.locationPrecision === 'GOVERNORATE' ? null : (talent.city ?? null);

  return {
    name: talent.displayName,
    heightCm: talent.heightCm ?? null,
    age: hideAge ? null : ageFromDob(talent.dob, now),
    city,
    verifiedCount: buildVerifiedCount(talent),
    creditsCount,
    capturedAt: now.toISOString(),
  };
}
