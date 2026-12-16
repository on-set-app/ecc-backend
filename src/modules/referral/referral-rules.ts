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

export interface CodeState {
  readonly kind: ReferralCodeKind;
  readonly status: ReferralCodeStatus;
  readonly maxUses: number;
  readonly usesCount: number;
  readonly expiresAt: Date | null;
  /** PERSONAL: the owner row (null when the owner was erased). */
  readonly owner: {
    readonly deletedAt: Date | null;
    readonly suspendedAt: Date | null;
  } | null;
}

/**
 * Why a code cannot be used right now, or null when it can. Checked in this
 * order: NOT_FOUND, REVOKED (the code, or a personal code whose owner is
 * gone, deleted or suspended), PAUSED (the code, or the global pause),
 * EXPIRED, USED_UP.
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
    (!code.owner ||
      code.owner.deletedAt !== null ||
      code.owner.suspendedAt !== null)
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
