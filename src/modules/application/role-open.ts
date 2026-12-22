import {
  hasApplyDeadlinePassed,
  hasShootEnded,
  isAdultAgeRangeValid,
} from "@shared";

import { isKidRole, producerVerifiedNow } from "../guardian/minor-reach";

import type { RoleForApply } from "./application.repository";

type OwnerFields = RoleForApply["project"]["producer"];
type OwnerBadge = "verified" | "verificationExpiresAt";

/**
 * The fields the open-role rule reads (RoleForApply minus its payload). The
 * owner's badge is optional here: a row read without it reads as not
 * verified, which keeps a KID role closed (UX phase B7).
 */
export type RoleOpenFields = Pick<
  RoleForApply,
  "closedAt" | "ageMin" | "ageMax" | "ageGroup"
> & {
  readonly project: Omit<RoleForApply["project"], "producer"> & {
    readonly producer: Omit<OwnerFields, OwnerBadge> &
      Partial<Pick<OwnerFields, OwnerBadge>>;
  };
};

/**
 * Why a role cannot take an application right now, in the order checked:
 *   PROJECT_NOT_LIVE   project not PUBLISHED, deleted, or hidden by moderation
 *   ROLE_CLOSED        the role has closedAt
 *   DEADLINE_PASSED    the apply deadline's Cairo day is over
 *   SHOOT_ENDED        the shoot has ended
 *   OWNER_UNAVAILABLE  the producer or its account is deleted, hidden or
 *                      suspended
 *   OWNER_NOT_VERIFIED UX phase B7, switch on: a KID role (minor-reach.ts)
 *                      whose project owner is not verified now. Always the
 *                      owner's badge, never a team member's (B6).
 *   AGE_RANGE_NOT_ADULT a legacy role whose age range goes below 18 (UX phase
 *                      B7: unless the switch is on and it is a KID role; a
 *                      legacy KID role, whose ages break the KID rule, keeps
 *                      this check, as with the switch off)
 */
export type RoleNotOpenReason =
  | "PROJECT_NOT_LIVE"
  | "ROLE_CLOSED"
  | "DEADLINE_PASSED"
  | "SHOOT_ENDED"
  | "OWNER_UNAVAILABLE"
  | "OWNER_NOT_VERIFIED"
  | "AGE_RANGE_NOT_ADULT";

/**
 * "Open role" = a role a talent could apply to right now. One rule for
 * applying (ApplicationService.findOpenRole), inviting and the invite
 * sheet's role list (InvitationService). Pure: null when open.
 */
export function roleNotOpenReason(
  role: RoleOpenFields,
  now: Date,
  opts: { readonly guardianMinors: boolean },
): RoleNotOpenReason | null {
  const { project } = role;
  // A project hidden by moderation reads as not open, like the feed.
  if (
    project.status !== "PUBLISHED" ||
    project.deletedAt !== null ||
    project.hiddenAt !== null
  ) {
    return "PROJECT_NOT_LIVE";
  }
  if (role.closedAt !== null) return "ROLE_CLOSED";
  // QA 2026-11-02: the deadline sweep is hourly, so between sweeps a
  // lapsed deadline still read as open. Round 4 (G): lapsed = its Cairo day
  // is over, the sweep's own rule.
  if (
    project.applyDeadline &&
    hasApplyDeadlinePassed(project.applyDeadline, now)
  ) {
    return "DEADLINE_PASSED";
  }
  // Q1.5 (QA T-18): between sweeps an ended shoot is still closedAt=null.
  if (project.shootEnd && hasShootEnded(project.shootEnd, now)) {
    return "SHOOT_ENDED";
  }
  // A deleted, suspended or hidden producer stops accepting applications.
  const owner = project.producer;
  if (
    owner.deletedAt !== null ||
    owner.hiddenAt !== null ||
    owner.user.deletedAt !== null ||
    owner.user.suspendedAt !== null
  ) {
    return "OWNER_UNAVAILABLE";
  }
  // Decision 2026-11-02: no minor roles. A legacy role whose range goes
  // below 18 stays closed to applications until the close-minor-roles
  // script (or the owner) closes it.
  // UX phase B7: with the switch on, a KID role (ages that meet the KID
  // rule) is the one kind allowed under 18 (who may apply is the apply
  // rule's call), and only while the project's owner is verified now: the
  // check at role writes is not enough once the badge lapses (B7 review).
  if (opts.guardianMinors && isKidRole(role)) {
    const verified = producerVerifiedNow(
      {
        verified: owner.verified ?? false,
        verificationExpiresAt: owner.verificationExpiresAt ?? null,
      },
      now,
    );
    return verified ? null : "OWNER_NOT_VERIFIED";
  }
  if (!isAdultAgeRangeValid({ ageMin: role.ageMin, ageMax: role.ageMax })) {
    return "AGE_RANGE_NOT_ADULT";
  }
  return null;
}
