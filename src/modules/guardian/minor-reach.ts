import type {
  Prisma,
  ProducerProfile,
  RoleAgeGroup,
  TalentProfile,
} from "@prisma/client";

import { TALENT_MIN_AGE_YEARS, type AgeGroupRefusalReason } from "@shared";

import { ageFromDob } from "../talent/helpers/age";

// =============================================================================
// UX phase B7: who may reach a minor's profile, and which roles are for whom.
// -----------------------------------------------------------------------------
// The single source of the minor rules that discovery, search, profile reads,
// invitations, applications and offers apply. Each JS predicate has its SQL
// twin next to it; a spec keeps the pairs in step.
//
// A profile is GUARDIAN-MANAGED when guardian setup made it (guardianSetupAt):
// a child's profile held by the adult account of its guardian. Other minors
// (isMinor, from before the marketplace went adult-only in Q1.9) are LEGACY.
//
//   switch off: today's rule — a legacy minor with approved guardian consent
//               shows as before; a guardian-managed profile reaches nobody.
//   switch on:  a guardian-managed profile with approved consent (its
//               guardian's ID verification is approved) reaches producers
//               whose own verification is approved, and nobody else; a
//               legacy minor reaches nobody (no verified guardian on record).
// =============================================================================

type MinorFields = Pick<
  TalentProfile,
  "isMinor" | "guardianConsentStatus" | "guardianSetupAt"
>;

/** Who is looking: the switch, and whether it is a producer verified now. */
export interface MinorViewer {
  readonly switchOn: boolean;
  readonly verifiedProducer: boolean;
}

export function isGuardianManaged(
  talent: Pick<TalentProfile, "guardianSetupAt">,
): boolean {
  // Loose on purpose: a row read without the column is not guardian-managed.
  return talent.guardianSetupAt != null;
}

/**
 * A producer whose verification is approved right now: the badge is on and
 * has not run past its expiry (the lapse job clears it, maybe a little late).
 */
export function producerVerifiedNow(
  producer: Pick<ProducerProfile, "verified" | "verificationExpiresAt">,
  now: Date = new Date(),
): boolean {
  return (
    producer.verified === true &&
    (producer.verificationExpiresAt === null ||
      producer.verificationExpiresAt > now)
  );
}

/** May this viewer reach the profile, as far as being a minor goes? */
export function minorReachable(
  talent: MinorFields,
  viewer: MinorViewer,
): boolean {
  if (!talent.isMinor) return true;
  if (talent.guardianConsentStatus !== "APPROVED") return false;
  if (!viewer.switchOn) return !isGuardianManaged(talent);
  return isGuardianManaged(talent) && viewer.verifiedProducer;
}

/** minorReachable as a TalentProfile filter. */
export function minorReachableWhere(
  viewer: MinorViewer,
): Prisma.TalentProfileWhereInput {
  if (!viewer.switchOn) {
    return {
      OR: [
        { isMinor: false },
        { guardianConsentStatus: "APPROVED", guardianSetupAt: null },
      ],
    };
  }
  if (!viewer.verifiedProducer) return { isMinor: false };
  return {
    OR: [
      { isMinor: false },
      { guardianConsentStatus: "APPROVED", guardianSetupAt: { not: null } },
    ],
  };
}

/**
 * Which roles a talent surface lists (feed, role detail, save, saved-search
 * and role-match alerts). Switch on: a minor's account only the roles for
 * guardian-managed minors (KID_ONLY), everyone else none of them (NO_KID).
 * Switch off: ALL, no filter, exactly as before; a role for minors left from
 * a time the switch was on is closed to applications (role-open.ts) and is
 * closed for good by the close-minor-roles script.
 */
export type RoleAudience = "ALL" | "KID_ONLY" | "NO_KID";

export function roleAudience(
  switchOn: boolean,
  minorAccount: boolean,
): RoleAudience {
  if (!switchOn) return "ALL";
  return minorAccount ? "KID_ONLY" : "NO_KID";
}

/** Positive form: a NOT on the nullable ageGroup would drop the NULL rows. */
export function roleAudienceWhere(
  audience: RoleAudience,
): Prisma.RoleWhereInput {
  switch (audience) {
    case "ALL":
      return {};
    case "KID_ONLY":
      return { ageGroup: "KID" };
    case "NO_KID":
      return { OR: [{ ageGroup: null }, { ageGroup: "ADULT" }] };
  }
}

export function isKidRole(role: {
  readonly ageGroup: RoleAgeGroup | string | null;
}): boolean {
  return role.ageGroup === "KID";
}

/** A minor by the flag or by the date of birth (the apply rule's test). */
export function isMinorTalent(
  talent: Pick<TalentProfile, "isMinor" | "dob">,
  now: Date = new Date(),
): boolean {
  return talent.isMinor || ageFromDob(talent.dob, now) < TALENT_MIN_AGE_YEARS;
}

/**
 * Switch on: why this talent and this role are for different ages, or null.
 * A role for minors takes guardian-managed profiles only; any other role
 * takes adults only.
 */
export function ageGroupRefusal(
  talent: Pick<TalentProfile, "isMinor" | "dob" | "guardianSetupAt">,
  role: { readonly ageGroup: RoleAgeGroup | string | null },
  now: Date = new Date(),
): AgeGroupRefusalReason | null {
  if (isKidRole(role)) {
    return isGuardianManaged(talent) ? null : "ROLE_FOR_MINORS";
  }
  return isMinorTalent(talent, now) ? "ROLE_FOR_ADULTS" : null;
}
