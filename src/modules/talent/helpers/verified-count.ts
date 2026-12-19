import { TRUST_COMPLETENESS_MIN, TRUST_LADDER_MAX } from "@shared";

// =============================================================================
// The trust ladder (ON-SET Phase 6).
// -----------------------------------------------------------------------------
// "Verified 3/4" is the badge on a talent's profile. This is the one table
// behind it, so every surface that shows the number agrees.
//
// Rendering an unearned slot is worse than rendering none: the number is a
// claim the platform is making on the talent's behalf.
// =============================================================================

/** Minimum talent shape the ladder needs. */
export interface LadderTalent {
  readonly completeness: number;
  readonly isMinor: boolean;
  readonly guardianConsentStatus: string | null;
  /** Non-null once a human reviewer approved a NATIONAL_ID or PASSPORT. */
  readonly idVerifiedAt: Date | null;
}

/**
 * Filled trust slots, out of TRUST_LADDER_MAX.
 *
 * The whole table lives in this one function so there is exactly one place
 * to change when a slot is added or its bar moves.
 */
export function buildVerifiedCount(talent: LadderTalent): number {
  let count = 0;

  // 1. Email. Since 2026-11-02 the only way to a session is a code sent to
  //    the account's email, so a talent profile cannot be created or kept
  //    up without a verified email (User.emailVerifiedAt is stamped on that
  //    first sign-in). Always filled — stated explicitly rather than
  //    silently seeding count at 1. The phone is typed in onboarding and NOT
  //    verified, so it earns no slot.
  count += 1;

  // 2. Profile completeness above the bar.
  if (talent.completeness >= TRUST_COMPLETENESS_MIN) count += 1;

  // 3. Guardian consent. Minors must have an APPROVED consent on file to be
  //    visible at all; adults have nothing to prove, so the slot is theirs.
  if (!talent.isMinor || talent.guardianConsentStatus === "APPROVED")
    count += 1;

  // 4. Government ID — filled by VerificationService.approve on a
  //    NATIONAL_ID or PASSPORT. Phase 6 is what made this slot reachable.
  if (talent.idVerifiedAt) count += 1;

  return Math.min(count, TRUST_LADDER_MAX);
}
