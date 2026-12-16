import type { Prisma, PrismaClient } from "@prisma/client";

import {
  ensurePersonalReferralCode,
  PERSONAL_CODE_HOLDER_WHERE,
} from "./referral-codes.service";

// =============================================================================
// Backfill: every existing talent gets a PERSONAL referral code (contract §8
// rollout: run before the owner turns the switch on). Idempotent: a talent
// who already has one is never selected, and a parallel creator (the app's
// own lazy creation) is read back by ensurePersonalReferralCode.
// =============================================================================

export const REFERRAL_BACKFILL_BATCH_SIZE = 200;

/** A live adult talent (minors never get one) with no personal code yet. */
export const TALENT_WITHOUT_CODE = {
  ...PERSONAL_CODE_HOLDER_WHERE,
  personalReferralCode: { is: null },
} as const satisfies Prisma.UserWhereInput;

export interface ReferralBackfillReport {
  /** Talents that had no code before this run. */
  readonly missing: number;
  /** Codes this run created (0 on a dry run). */
  readonly created: number;
}

export async function backfillPersonalReferralCodes(
  prisma: Pick<PrismaClient, "user" | "referralCode">,
  opts: { dryRun?: boolean; batchSize?: number } = {},
): Promise<ReferralBackfillReport> {
  const missing = await prisma.user.count({ where: TALENT_WITHOUT_CODE });
  if (opts.dryRun) return { missing, created: 0 };

  const take = opts.batchSize ?? REFERRAL_BACKFILL_BATCH_SIZE;
  let created = 0;
  let cursor: string | undefined;
  for (;;) {
    const batch = await prisma.user.findMany({
      // id > cursor, not Prisma's cursor/skip: the last row of a batch now
      // has a code, so it no longer matches the filter skip would assume.
      where: {
        ...TALENT_WITHOUT_CODE,
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      select: { id: true },
      orderBy: { id: "asc" },
      take,
    });
    if (batch.length === 0) break;
    for (const { id } of batch) {
      const before = await prisma.referralCode.findUnique({
        where: { ownerUserId: id },
        select: { id: true },
      });
      if (before) continue;
      if (await ensurePersonalReferralCode(prisma, id)) created += 1;
    }
    cursor = batch[batch.length - 1]!.id;
    if (batch.length < take) break;
  }
  return { missing, created };
}
