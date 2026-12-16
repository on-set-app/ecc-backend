import type { Prisma } from "@prisma/client";

import {
  displayReferralCode,
  type AdminReferralCode,
  type AdminReferralRedemption,
} from "@shared";

// =============================================================================
// Row → admin view for the referral back office (contract §7).
// =============================================================================

export const ADMIN_CODE_INCLUDE = {
  owner: {
    select: {
      fullName: true,
      talentProfile: { select: { displayName: true } },
    },
  },
} as const satisfies Prisma.ReferralCodeInclude;

export type AdminCodeRow = Prisma.ReferralCodeGetPayload<{
  include: typeof ADMIN_CODE_INCLUDE;
}>;

export interface CodeCounts {
  readonly qualified: number;
  readonly flagged: number;
}

export const NO_COUNTS: CodeCounts = { qualified: 0, flagged: 0 };

export function toAdminReferralCode(
  row: AdminCodeRow,
  counts: CodeCounts = NO_COUNTS,
): AdminReferralCode {
  return {
    id: row.id,
    code: row.code,
    displayCode: displayReferralCode(row.code),
    kind: row.kind,
    status: row.status,
    label: row.label,
    partnerName: row.partnerName,
    ownerUserId: row.ownerUserId,
    ownerName:
      row.owner?.talentProfile?.displayName ?? row.owner?.fullName ?? null,
    maxUses: row.maxUses,
    usesCount: row.usesCount,
    qualifiedCount: counts.qualified,
    flaggedCount: counts.flagged,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export const ADMIN_REDEMPTION_INCLUDE = {
  user: {
    select: {
      id: true,
      email: true,
      fullName: true,
      suspendedAt: true,
      talentProfile: { select: { displayName: true } },
    },
  },
} as const satisfies Prisma.ReferralRedemptionInclude;

export type AdminRedemptionRow = Prisma.ReferralRedemptionGetPayload<{
  include: typeof ADMIN_REDEMPTION_INCLUDE;
}>;

export function toAdminReferralRedemption(
  row: AdminRedemptionRow,
): AdminReferralRedemption {
  return {
    id: row.id,
    userId: row.userId,
    userName: row.user.talentProfile?.displayName ?? row.user.fullName ?? null,
    email: row.user.email,
    redeemedAt: row.createdAt.toISOString(),
    qualifiedAt: row.qualifiedAt?.toISOString() ?? null,
    flagged: row.flagged,
    suspended: row.user.suspendedAt !== null,
  };
}
