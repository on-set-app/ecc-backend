import { randomInt } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";

import { generateReferralCode, REFERRAL_PERSONAL_SEATS_DEFAULT } from "@shared";

import {
  ensurePersonalReferralCode,
  PERSONAL_CODE_HOLDER_WHERE,
} from "./referral-codes.service";

// =============================================================================
// Backfill: every existing adult talent with a live profile gets a PERSONAL
// referral code (contract §8 rollout: run before the owner turns the switch
// on; also run by the admin all-talents seat grant). Batched: one createMany
// per batch, so a large table needs a few statements, not one round trip per
// talent. Idempotent: a talent who already has one is never selected, and
// skipDuplicates leaves a parallel creator's row (the app's own lazy
// creation) alone.
// =============================================================================

export const REFERRAL_BACKFILL_BATCH_SIZE = 1000;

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

type BackfillDb = Pick<PrismaClient, "user" | "referralCode">;

export async function backfillPersonalReferralCodes(
  prisma: BackfillDb,
  opts: { dryRun?: boolean; batchSize?: number } = {},
): Promise<ReferralBackfillReport> {
  const missing = await prisma.user.count({ where: TALENT_WITHOUT_CODE });
  if (opts.dryRun) return { missing, created: 0 };

  const take = opts.batchSize ?? REFERRAL_BACKFILL_BATCH_SIZE;
  let created = 0;
  let cursor: string | undefined;
  for (;;) {
    const batch = await prisma.user.findMany({
      // id > cursor, not Prisma's cursor/skip: the batch's rows now have a
      // code, so they no longer match the filter skip would assume.
      where: {
        ...TALENT_WITHOUT_CODE,
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      select: { id: true },
      orderBy: { id: "asc" },
      take,
    });
    if (batch.length === 0) break;
    created += await createBatch(
      prisma,
      batch.map((u) => u.id),
    );
    cursor = batch[batch.length - 1]!.id;
    if (batch.length < take) break;
  }
  return { missing, created };
}

/** One createMany for the batch; the rare random-code collision one by one. */
async function createBatch(
  prisma: BackfillDb,
  userIds: readonly string[],
): Promise<number> {
  const { count } = await prisma.referralCode.createMany({
    data: userIds.map((ownerUserId) => ({
      code: generateReferralCode(randomInt),
      kind: "PERSONAL" as const,
      ownerUserId,
      maxUses: REFERRAL_PERSONAL_SEATS_DEFAULT,
    })),
    skipDuplicates: true,
  });
  if (count === userIds.length) return count;

  // Skipped rows: a code that collided (retry with a fresh one) or an owner
  // whose code a parallel creator just made (leave it, do not count it).
  const have = await prisma.referralCode.findMany({
    where: { ownerUserId: { in: [...userIds] } },
    select: { ownerUserId: true },
  });
  const coded = new Set(have.map((c) => c.ownerUserId));
  let created = count;
  for (const id of userIds) {
    if (coded.has(id)) continue;
    if (await ensurePersonalReferralCode(prisma, id)) created += 1;
  }
  return created;
}
