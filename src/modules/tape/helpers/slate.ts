import {
  TAPE_SLATE_COMPLETENESS_MIN,
  TAPE_VERIFIED_LADDER_MAX,
  type TapeSlateSnapshot,
} from '@shared';

import { ageFromDob } from '../../talent/helpers/age';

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
//  2. verifiedCount counts only what the platform has actually checked.
//     Slot 4 (government ID) cannot fill until Phase 6 ships the talent
//     verification flow — see buildVerifiedCount below.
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
}

/**
 * Filled trust slots, out of TAPE_VERIFIED_LADDER_MAX.
 *
 * The whole table lives here rather than being scattered across the mapper
 * so that Phase 6 has exactly one place to change when government-ID
 * verification lands.
 */
export function buildVerifiedCount(talent: SlateTalent): number {
  let count = 0;

  // 1. Phone. Signup is OTP-gated, so a talent profile cannot exist without
  //    a verified phone number. Always filled — stated explicitly rather
  //    than silently seeding count at 1.
  count += 1;

  // 2. Profile completeness above the bar.
  if (talent.completeness >= TAPE_SLATE_COMPLETENESS_MIN) count += 1;

  // 3. Guardian consent. Minors must have an APPROVED consent on file to be
  //    visible at all; adults have nothing to prove, so the slot is theirs.
  if (!talent.isMinor || talent.guardianConsentStatus === 'APPROVED') count += 1;

  // 4. Government ID — Phase 6 owns this. Deliberately never filled here:
  //    rendering an unearned trust slot is worse than rendering none.

  return Math.min(count, TAPE_VERIFIED_LADDER_MAX);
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
