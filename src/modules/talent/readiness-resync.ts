import type { PrismaClient } from "@prisma/client";

import { readReadyTabs, resyncReadyTabs, sameTabs } from "./helpers/readiness";

// =============================================================================
// Talent profile phase (B4) — recompute every talent's stored readyTabs.
// -----------------------------------------------------------------------------
// The API keeps readyTabs in step on every input write. This one-off covers
// what the migration's '{}' backfill cannot: B1 going live before B4 (talents
// filled B1 inputs before readiness existed). Run it once after B4's
// migration in that case, and before turning READINESS_MATCH_CAP on.
//
// Batched by id (id > cursor, as the referral backfill does); each talent in
// its own small transaction that takes the talent lock (syncReadyTabs), so a
// concurrent profile or media write simply serialises with it. Idempotent: a
// second run changes nothing. A dry run reads and compares, writing nothing.
// =============================================================================

export const READINESS_RESYNC_BATCH_SIZE = 200;

export interface ReadinessResyncReport {
  /** Talent profiles looked at. */
  readonly scanned: number;
  /** Profiles whose stored readyTabs changed (would change, on a dry run). */
  readonly changed: number;
}

type ResyncDb = Pick<PrismaClient, "talentProfile" | "$transaction">;

export async function resyncAllReadyTabs(
  prisma: ResyncDb,
  opts: { dryRun?: boolean; batchSize?: number } = {},
): Promise<ReadinessResyncReport> {
  const take = opts.batchSize ?? READINESS_RESYNC_BATCH_SIZE;
  let scanned = 0;
  let changed = 0;
  let cursor: string | undefined;
  for (;;) {
    const batch = await prisma.talentProfile.findMany({
      where: cursor ? { id: { gt: cursor } } : {},
      select: { id: true },
      orderBy: { id: "asc" },
      take,
    });
    if (batch.length === 0) break;
    for (const { id } of batch) {
      scanned += 1;
      if (await resyncOne(prisma, id, opts.dryRun === true)) changed += 1;
    }
    cursor = batch[batch.length - 1]!.id;
    if (batch.length < take) break;
  }
  return { scanned, changed };
}

async function resyncOne(
  prisma: ResyncDb,
  talentId: string,
  dryRun: boolean,
): Promise<boolean> {
  if (dryRun) {
    const read = await readReadyTabs(prisma, talentId);
    return read !== null && !sameTabs(read.stored, read.next);
  }
  const result = await prisma.$transaction((tx) =>
    resyncReadyTabs(tx, talentId),
  );
  return result?.changed === true;
}
