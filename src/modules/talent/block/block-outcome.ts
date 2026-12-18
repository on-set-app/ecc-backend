import { Prisma, type TalentProducerBlock } from "@prisma/client";

import type { AdminTalentBlockCascade } from "@shared";

import type { BlockCascadeResult } from "./block-cascade";

// =============================================================================
// What a block did, kept on its TalentProducerBlock row for moderation
// (round 4 set 3 follow-up; GET /v1/admin/talent-blocks).
// -----------------------------------------------------------------------------
// Counts. The four BlockProducerResult gives the talent. A row made by this
// build starts at 0 (NEW_BLOCK_ROW_COUNTS, on create), and every block
// request on the pair, the first and each repeat, adds its own run's counts.
// So the row holds the totals for the block as it stands. An unblock deletes
// the row, and a later block starts again from 0. Adding, not overwriting:
// a repeat block's run is usually all 0 (contract §4.2), and overwriting
// would wipe the first run's numbers, for instance when the talent blocks
// again only to add a report. A row from before this change has no counts
// (null). Its first run was never recorded, so a repeat leaves it null
// (NULL + n is NULL in SQL) instead of showing a partial total as if it were
// the whole.
//
// Report. The id the latest alsoReport run filed or matched; a run without
// alsoReport keeps the stored one. Report deletion sets it null (FK).
//
// One UPDATE inside the block's transaction, after the cascade and the
// report, so it commits or rolls back with them. It leaves updatedAt alone:
// that still moves only when a repeat block sends a reason or a note.
// =============================================================================

/** The counts a row made by this build starts from, before its first run. */
export const NEW_BLOCK_ROW_COUNTS = {
  withdrawnApplications: 0,
  declinedBookings: 0,
  declinedInvitations: 0,
  closedThreads: 0,
  cancelledBookings: 0,
} as const satisfies AdminTalentBlockCascade;

export interface BlockOutcomeRecord {
  readonly talentId: string;
  readonly producerId: string;
  /** This run's counts (blockOutcomeCounts). */
  readonly cascade: AdminTalentBlockCascade;
  /** The report this run filed or matched; null keeps the stored one. */
  readonly reportId: string | null;
}

/** The counts a cascade run adds to its row: its cancelled bookings as a number. */
export function blockOutcomeCounts(
  cascade: BlockCascadeResult,
): AdminTalentBlockCascade {
  return {
    withdrawnApplications: cascade.withdrawnApplications,
    declinedBookings: cascade.declinedBookings,
    declinedInvitations: cascade.declinedInvitations,
    closedThreads: cascade.closedThreads,
    cancelledBookings: cascade.cancelledBookings.length,
  };
}

/** Adds this run's counts to the row and links its report. */
export async function recordBlockOutcome(
  tx: Prisma.TransactionClient,
  { talentId, producerId, cascade, reportId }: BlockOutcomeRecord,
): Promise<void> {
  await tx.$executeRaw(Prisma.sql`
    UPDATE "TalentProducerBlock"
    SET "withdrawnApplications" = "withdrawnApplications" + ${cascade.withdrawnApplications},
        "declinedBookings" = "declinedBookings" + ${cascade.declinedBookings},
        "declinedInvitations" = "declinedInvitations" + ${cascade.declinedInvitations},
        "closedThreads" = "closedThreads" + ${cascade.closedThreads},
        "cancelledBookings" = "cancelledBookings" + ${cascade.cancelledBookings},
        "reportId" = COALESCE(CAST(${reportId} AS TEXT), "reportId")
    WHERE "talentId" = ${talentId} AND "producerId" = ${producerId}`);
}

type StoredCounts = Pick<TalentProducerBlock, keyof AdminTalentBlockCascade>;

/**
 * The row's counts for the admin read; null when it has none (a block from
 * before this change). The CHECK TalentProducerBlock_cascade_counts (last
 * rewritten in migration 20261218130000_booking_block_rules) keeps them all
 * set or all null.
 */
export function storedCascade(
  row: StoredCounts,
): AdminTalentBlockCascade | null {
  const {
    withdrawnApplications,
    declinedBookings,
    declinedInvitations,
    closedThreads,
    cancelledBookings,
  } = row;
  if (
    withdrawnApplications === null ||
    declinedBookings === null ||
    declinedInvitations === null ||
    closedThreads === null ||
    cancelledBookings === null
  ) {
    return null;
  }
  return {
    withdrawnApplications,
    declinedBookings,
    declinedInvitations,
    closedThreads,
    cancelledBookings,
  };
}
