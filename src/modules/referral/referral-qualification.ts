import type { Prisma } from "@prisma/client";

import {
  Events,
  REFERRAL_FOUNDING_THRESHOLD,
  REFERRAL_PERSONAL_SEATS_CAP,
  type ReferralSeatEarnedPayload,
} from "@shared";

import { emitSettled } from "../../common/events/emit-settled";

type Tx = Prisma.TransactionClient;

// =============================================================================
// Qualification (contract §6). Runs INSIDE the ID-approval transaction (the
// admin approve and the Didit reconcile), right where the talent's
// idVerifiedAt is stamped, so an approval and its reward commit together.
// Idempotent: the conditional qualifiedAt write has one winner, and a
// flagged redemption never qualifies. No timer.
// =============================================================================

/**
 * Qualify `userId`'s redemption, if it has an unflagged, unqualified one.
 * For a PERSONAL code: +1 seat while maxUses < REFERRAL_PERSONAL_SEATS_CAP,
 * then Founding Talent once the owner has REFERRAL_FOUNDING_THRESHOLD
 * qualified invitees. Returns the notification to send after commit (only
 * when a seat was actually added), else null.
 */
export async function qualifyReferralInTx(
  tx: Tx,
  userId: string,
  now: Date,
): Promise<ReferralSeatEarnedPayload | null> {
  const redemption = await tx.referralRedemption.findUnique({
    where: { userId },
    include: { code: true },
  });
  if (!redemption || redemption.flagged || redemption.qualifiedAt) return null;

  const won = await tx.referralRedemption.updateMany({
    where: { id: redemption.id, qualifiedAt: null, flagged: false },
    data: { qualifiedAt: now },
  });
  if (won.count === 0) return null;

  const { code } = redemption;
  const ownerUserId = code.kind === "PERSONAL" ? code.ownerUserId : null;
  if (!ownerUserId) return null;

  const seat = await tx.referralCode.updateMany({
    where: { id: code.id, maxUses: { lt: REFERRAL_PERSONAL_SEATS_CAP } },
    data: { maxUses: { increment: 1 } },
  });

  const qualified = await tx.referralRedemption.count({
    where: { codeId: code.id, qualifiedAt: { not: null } },
  });
  if (qualified >= REFERRAL_FOUNDING_THRESHOLD) {
    await tx.talentProfile.updateMany({
      where: { userId: ownerUserId, foundingTalentAt: null },
      data: { foundingTalentAt: now },
    });
  }

  if (seat.count === 0) return null;
  const after = await tx.referralCode.findUniqueOrThrow({
    where: { id: code.id },
    select: {
      maxUses: true,
      usesCount: true,
      owner: { select: { talentProfile: { select: { id: true } } } },
    },
  });
  return {
    recipientUserId: ownerUserId,
    talentProfileId: after.owner?.talentProfile?.id ?? null,
    codeId: code.id,
    seatsLeft: Math.max(0, after.maxUses - after.usesCount),
  };
}

/** After the approval commits: tell the inviter (REFERRAL_SEAT_EARNED). */
export async function announceSeatEarned(
  events: Parameters<typeof emitSettled>[0],
  payload: ReferralSeatEarnedPayload | null,
): Promise<void> {
  if (payload) await emitSettled(events, Events.ReferralSeatEarned, payload);
}
