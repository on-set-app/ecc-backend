import {
  REFERRAL_PERSONAL_SEATS_CAP,
  type ReferralCodeKind,
  type ReferralCodeStatus,
  type ReferralInvalidReason,
  type ReferralInviteeStatus,
} from "@shared";

// =============================================================================
// Pure referral rules (contract §1, §3, §5, §6), unit-tested on their own.
// =============================================================================

/** What the rules need about a personal code's owner. */
export interface CodeOwnerState {
  readonly role: string;
  readonly deletedAt: Date | null;
  readonly suspendedAt: Date | null;
  /** The talent profile row, deleted or not; null when there never was one. */
  readonly talentProfile: {
    readonly deletedAt: Date | null;
    readonly isMinor: boolean;
  } | null;
}

export interface CodeState {
  readonly kind: ReferralCodeKind;
  readonly status: ReferralCodeStatus;
  readonly maxUses: number;
  readonly usesCount: number;
  readonly expiresAt: Date | null;
  /** PERSONAL: the owner row (null when the owner was erased). */
  readonly owner: CodeOwnerState | null;
}

/**
 * Only a TALENT with a live, adult talent profile holds (gets, shows or
 * shares) a personal code. A fresh sign-up is a TALENT row with no profile,
 * so the role alone is not enough; minors never get one. Suspension is not
 * checked here: a suspended owner's code reads REVOKED (unavailableReason).
 */
export function mayHoldPersonalCode(owner: CodeOwnerState | null): boolean {
  return (
    owner !== null &&
    owner.role === "TALENT" &&
    owner.deletedAt === null &&
    owner.talentProfile !== null &&
    owner.talentProfile.deletedAt === null &&
    !owner.talentProfile.isMinor
  );
}

/**
 * The check screen shows the inviter's first name and photo only when their
 * talent profile is public anyway: live, visibility PUBLIC, not hidden by a
 * moderator, and not a minor's.
 */
export function inviterIsPublic(
  profile: {
    readonly deletedAt: Date | null;
    readonly hiddenAt: Date | null;
    readonly isMinor: boolean;
    readonly visibility: string;
  } | null,
): boolean {
  return (
    profile !== null &&
    profile.deletedAt === null &&
    profile.hiddenAt === null &&
    !profile.isMinor &&
    profile.visibility === "PUBLIC"
  );
}

/**
 * Why a code cannot be used right now, or null when it can. Checked in this
 * order: NOT_FOUND, REVOKED (the code, or a personal code whose owner is
 * gone, deleted, suspended, or no longer holds a personal code — see
 * mayHoldPersonalCode), PAUSED (the code, or the global pause), EXPIRED,
 * USED_UP.
 */
export function unavailableReason(
  code: CodeState | null,
  referralsPaused: boolean,
  now: Date,
): ReferralInvalidReason | null {
  if (!code) return "NOT_FOUND";
  if (code.status === "REVOKED") return "REVOKED";
  if (
    code.kind === "PERSONAL" &&
    (!mayHoldPersonalCode(code.owner) || code.owner?.suspendedAt != null)
  ) {
    return "REVOKED";
  }
  if (code.status === "PAUSED" || referralsPaused) return "PAUSED";
  if (code.expiresAt && code.expiresAt.getTime() <= now.getTime()) {
    return "EXPIRED";
  }
  if (code.usesCount >= code.maxUses) return "USED_UP";
  return null;
}

/**
 * Does the sign-up switch apply to an account whose role was confirmed at
 * `roleConfirmedAt`? Only to accounts confirmed while the switch was on (at
 * or after `talentReferralRequiredSince`) or not confirmed yet: an account
 * confirmed before the owner turned it on is never stranded by it. With no
 * recorded start (a row written by hand), no confirmed account is held.
 */
export function referralRequiredFor(
  settings: {
    readonly talentReferralRequired: boolean;
    readonly talentReferralRequiredSince: Date | null;
  },
  roleConfirmedAt: Date | null,
): boolean {
  if (!settings.talentReferralRequired) return false;
  if (roleConfirmedAt === null) return true;
  const since = settings.talentReferralRequiredSince;
  return since !== null && roleConfirmedAt.getTime() >= since.getTime();
}

/** Seats as GET /v1/me/referrals shows them. */
export function seatsOf(code: { maxUses: number; usesCount: number }): {
  seatsTotal: number;
  seatsUsed: number;
  seatsLeft: number;
  seatsCap: number;
} {
  return {
    seatsTotal: code.maxUses,
    seatsUsed: code.usesCount,
    seatsLeft: Math.max(0, code.maxUses - code.usesCount),
    seatsCap: REFERRAL_PERSONAL_SEATS_CAP,
  };
}

/** VERIFIED = qualified; PROFILE_DONE = live talent profile; else JOINED. */
export function inviteeStatus(invitee: {
  qualifiedAt: Date | null;
  hasLiveTalentProfile: boolean;
}): ReferralInviteeStatus {
  if (invitee.qualifiedAt) return "VERIFIED";
  if (invitee.hasLiveTalentProfile) return "PROFILE_DONE";
  return "JOINED";
}

/** The first word of a name, or null — never the whole legal name. */
export function firstNameOf(
  ...names: Array<string | null | undefined>
): string | null {
  for (const name of names) {
    const first = name?.trim().split(/\s+/)[0];
    if (first) return first;
  }
  return null;
}
