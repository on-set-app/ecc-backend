import type {
  Prisma,
  ProducerProfile,
  RoleAgeGroup,
  TalentProfile,
} from "@prisma/client";

import {
  KID_ROLE_AGE_MAX,
  TALENT_MIN_AGE_YEARS,
  kidRoleAgeIssue,
  type AgeGroupRefusalReason,
} from "@shared";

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
//
// A role is a KID ROLE (for guardian-managed minors) when its ageGroup is KID
// and its ages meet the KID rule (kidRoleAgeIssue: an upper age, both bounds
// at most 17). Every role written with the switch on meets it. A KID row
// whose ages break it is a LEGACY KID ROLE (from before the adults-only rule:
// no ages, or an adult or mixed range): with the switch on it is read as with
// the switch off, a role like any other, so adults keep today's answer on it
// and children never reach it (B7 review, finding 2). A KID role is open to
// children only while its project's owner is verified now (finding 1); who
// may see or take it never depends on the owner, only whether it is open.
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

/** producerVerifiedNow as a ProducerProfile filter (its SQL twin). */
export function producerVerifiedNowWhere(
  now: Date = new Date(),
): Prisma.ProducerProfileWhereInput {
  return {
    verified: true,
    OR: [
      { verificationExpiresAt: null },
      { verificationExpiresAt: { gt: now } },
    ],
  };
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
 * and role-match alerts). Switch on: a minor's account only the KID roles
 * open to children (KID_ONLY), everyone else every role but the KID roles
 * (NO_KID, legacy KID roles included). Switch off: ALL, no filter, exactly as
 * before; a role for minors left from a time the switch was on is closed to
 * applications (role-open.ts) and is closed for good by the close-minor-roles
 * script.
 */
export type RoleAudience = "ALL" | "KID_ONLY" | "NO_KID";

export function roleAudience(
  switchOn: boolean,
  minorAccount: boolean,
): RoleAudience {
  if (!switchOn) return "ALL";
  return minorAccount ? "KID_ONLY" : "NO_KID";
}

/** The ages of a KID role (kidRoleAgeIssue === null), as a Role filter. */
const KID_AGES_WHERE: Prisma.RoleWhereInput[] = [
  // `<=` is never true on NULL: an upper age is required.
  { ageMax: { lte: KID_ROLE_AGE_MAX } },
  { OR: [{ ageMin: null }, { ageMin: { lte: KID_ROLE_AGE_MAX } }] },
];

/**
 * isKidRole as a Role filter, and KID_ONLY also needs the project's owner
 * verified now (`now`). Positive forms throughout: a NOT on the nullable
 * ageGroup or ages would drop the NULL rows.
 */
export function roleAudienceWhere(
  audience: RoleAudience,
  now: Date = new Date(),
): Prisma.RoleWhereInput {
  switch (audience) {
    case "ALL":
      return {};
    case "KID_ONLY":
      return {
        AND: [
          { ageGroup: "KID" },
          ...KID_AGES_WHERE,
          { project: { producer: producerVerifiedNowWhere(now) } },
        ],
      };
    case "NO_KID":
      return {
        OR: [
          { ageGroup: null },
          { ageGroup: "ADULT" },
          // A legacy KID role: its ages break the KID rule.
          {
            ageGroup: "KID",
            OR: [
              { ageMax: null },
              { ageMax: { gt: KID_ROLE_AGE_MAX } },
              { ageMin: { gt: KID_ROLE_AGE_MAX } },
            ],
          },
        ],
      };
  }
}

/** The role fields the KID role rule reads. */
export interface KidRoleFields {
  readonly ageGroup: RoleAgeGroup | string | null;
  readonly ageMin: number | null;
  readonly ageMax: number | null;
}

/**
 * Switch on: a role for guardian-managed minors. ageGroup KID and ages that
 * meet the KID rule; a legacy KID role (ages that break it) is not one.
 */
export function isKidRole(role: KidRoleFields): boolean {
  return (
    role.ageGroup === "KID" &&
    kidRoleAgeIssue({
      ageMin: role.ageMin ?? null,
      ageMax: role.ageMax ?? null,
    }) === null
  );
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
 * A KID role takes guardian-managed profiles only; any other role (a legacy
 * KID role included) takes adults only.
 */
export function ageGroupRefusal(
  talent: Pick<TalentProfile, "isMinor" | "dob" | "guardianSetupAt">,
  role: KidRoleFields,
  now: Date = new Date(),
): AgeGroupRefusalReason | null {
  if (isKidRole(role)) {
    return isGuardianManaged(talent) ? null : "ROLE_FOR_MINORS";
  }
  return isMinorTalent(talent, now) ? "ROLE_FOR_ADULTS" : null;
}
