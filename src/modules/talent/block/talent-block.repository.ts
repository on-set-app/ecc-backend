import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import type { BlockReason } from "@shared";

import { redactContactDetails } from "../../../common/anti-leakage/anti-leakage";
import { NotFoundError } from "../../../common/errors/app-error";
import { TalentBlockLimitError } from "../../../common/errors/domain-errors";
import { PrismaService } from "../../../infra/prisma/prisma.service";

import { bookingsABlockCancels } from "./block-bookings";
import { runBlockCascade, type BlockCascadeResult } from "./block-cascade";
import {
  NEW_BLOCK_ROW_COUNTS,
  blockOutcomeCounts,
  recordBlockOutcome,
} from "./block-outcome";
import { fileBlockReport, type BlockReportArgs } from "./block-report";

// =============================================================================
// TalentBlockRepository — the block and unblock transactions (round 4 set 3).
// -----------------------------------------------------------------------------
// A block is ONE transaction: the talent's row lock (so one talent's blocks
// and unblocks run one at a time; see lockTalent), the producer check, the
// block list (TalentProfile.blockedProducers, the array every reader uses),
// the block row with its reason and note, the cascade, the optional report,
// and what the block did (counts and report link) back on the row
// (block-outcome.ts). Any failure — an unknown producer, a full list, a
// failed write — rolls all of it back: no block, no row, no report, no
// notices (those go after commit).
// =============================================================================

/** The cascade's lock and write round trips are few; leave room anyway. */
const BLOCK_TRANSACTION_TIMEOUT_MS = 15_000;
const BLOCK_TRANSACTION_MAX_WAIT_MS = 5_000;

export interface BlockArgs {
  readonly talentId: string;
  readonly talentUserId: string;
  readonly producerId: string;
  /** Set on the row when sent; undefined keeps a repeat block's stored one. */
  readonly reason: BlockReason | undefined;
  /** Trimmed; "" clears. Undefined keeps a repeat block's stored one. */
  readonly note: string | undefined;
  readonly alsoReport: boolean;
  readonly max: number;
}

export interface BlockOutcome {
  readonly producerUserId: string;
  readonly cascade: BlockCascadeResult;
  readonly reportId: string | null;
}

/** A booking the block preview lists (GET /v1/talents/me/block-preview). */
export interface BlockPreviewRow {
  readonly id: string;
  readonly role: {
    readonly title: string;
    readonly project: {
      readonly title: string;
      readonly shootStart: Date | null;
      readonly shootEnd: Date | null;
    };
  };
}

@Injectable()
export class TalentBlockRepository {
  constructor(private readonly prisma: PrismaService) {}

  block(args: BlockArgs): Promise<BlockOutcome> {
    return this.prisma.$transaction(
      async (tx) => {
        await lockTalent(tx, args.talentId);
        const producer = await tx.producerProfile.findUnique({
          where: { id: args.producerId },
          select: { id: true, userId: true },
        });
        if (!producer) throw new NotFoundError("Producer not found");
        await addToBlockList(tx, args);
        const row = await upsertBlockRow(tx, args);
        const now = new Date();
        const cascade = await runBlockCascade(tx, {
          talentId: args.talentId,
          producerId: args.producerId,
          now,
        });
        const reportId = args.alsoReport
          ? await fileBlockReport(tx, {
              reporterUserId: args.talentUserId,
              producerId: args.producerId,
              ...reportContent(args, row),
            })
          : null;
        await recordBlockOutcome(tx, {
          talentId: args.talentId,
          producerId: args.producerId,
          cascade: blockOutcomeCounts(cascade),
          reportId,
        });
        return { producerUserId: producer.userId, cascade, reportId };
      },
      {
        timeout: BLOCK_TRANSACTION_TIMEOUT_MS,
        maxWait: BLOCK_TRANSACTION_MAX_WAIT_MS,
      },
    );
  }

  /**
   * The bookings a block would cancel if it ran at `now`: the cascade's own
   * filter, soonest shoot first. No producer check, so an unknown id reads
   * as an empty list.
   */
  bookingsABlockCancels(
    talentId: string,
    producerId: string,
    now: Date,
  ): Promise<BlockPreviewRow[]> {
    return this.prisma.booking.findMany({
      where: bookingsABlockCancels(talentId, producerId, now),
      select: {
        id: true,
        role: {
          select: {
            title: true,
            project: {
              select: { title: true, shootStart: true, shootEnd: true },
            },
          },
        },
      },
      orderBy: [
        { role: { project: { shootStart: { sort: "asc", nulls: "last" } } } },
        { id: "asc" },
      ],
    });
  }

  /**
   * Take the producer off the list and drop its row, together. True when
   * the list changed (the cue for messaging to reopen the threads).
   */
  unblock(talentId: string, producerId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await lockTalent(tx, talentId);
      // QA 2026-11-02 (N-5): one atomic array_remove.
      const changed = await tx.$executeRaw`
        UPDATE "TalentProfile"
        SET "blockedProducers" = array_remove("blockedProducers", ${producerId}),
            "updatedAt" = NOW()
        WHERE "id" = ${talentId} AND ${producerId} = ANY("blockedProducers")`;
      await tx.talentProducerBlock.deleteMany({
        where: { talentId, producerId },
      });
      return changed > 0;
    });
  }
}

/**
 * Serialises one talent's blocks and unblocks. FOR NO KEY UPDATE, not FOR
 * UPDATE: the foreign-key checks on Booking, TapeRequest, Invitation and
 * Thread take FOR KEY SHARE on the talent row, which FOR UPDATE would block.
 * A producer issuing an offer (Application lock, then the booking insert's
 * check on talentId) would then wait on the block while the block waits on
 * that Application: a deadlock. NO KEY UPDATE still excludes another
 * block's, unblock's or profile write's lock on the row.
 */
async function lockTalent(
  tx: Prisma.TransactionClient,
  talentId: string,
): Promise<void> {
  await tx.$queryRaw(
    Prisma.sql`SELECT "id" FROM "TalentProfile" WHERE "id" = ${talentId} FOR NO KEY UPDATE`,
  );
}

/**
 * QA 2026-11-02 (N-5): one guarded `array_append` — no duplicates, and the
 * cap is checked in the same statement. Not appended and not already there
 * means the list is full: 409, and the whole block rolls back.
 */
async function addToBlockList(
  tx: Prisma.TransactionClient,
  { talentId, producerId, max }: BlockArgs,
): Promise<void> {
  const appended = await tx.$executeRaw`
    UPDATE "TalentProfile"
    SET "blockedProducers" = array_append("blockedProducers", ${producerId}),
        "updatedAt" = NOW()
    WHERE "id" = ${talentId} AND NOT (${producerId} = ANY("blockedProducers"))
      AND cardinality("blockedProducers") < ${max}`;
  if (appended > 0) return;
  const listed = await tx.talentProfile.count({
    where: { id: talentId, blockedProducers: { has: producerId } },
  });
  if (listed === 0) {
    throw new TalentBlockLimitError(
      `You can block up to ${max} producers; unblock one to block another`,
    );
  }
}

interface StoredBlock {
  readonly reason: string | null;
  readonly note: string | null;
}

/**
 * The reason and note ride on the row; a repeat block updates what it sends.
 * A new row starts its counts at 0 (a repeat keeps its totals; see
 * block-outcome.ts). Returns the reason and note as stored after this block.
 */
async function upsertBlockRow(
  tx: Prisma.TransactionClient,
  { talentId, producerId, reason, note }: BlockArgs,
): Promise<StoredBlock> {
  // Admin-only, but stored with the same contact redaction as report notes.
  const storedNote =
    note === undefined ? undefined : redactContactDetails(note) || null;
  return tx.talentProducerBlock.upsert({
    where: { talentId_producerId: { talentId, producerId } },
    create: {
      talentId,
      producerId,
      reason: reason ?? null,
      note: storedNote ?? null,
      ...NEW_BLOCK_ROW_COUNTS,
    },
    update: {
      ...(reason !== undefined && { reason }),
      ...(storedNote !== undefined && { note: storedNote }),
    },
    select: { reason: true, note: true },
  });
}

/**
 * What the report says: the block as it stands after this request. The
 * reason is the row's (this request's when it sent one, else the earlier
 * one). The note is the request's own, raw, so the report's redaction can
 * flag it; a request without one reports the note given earlier (already
 * redacted on the row) — a repeat block with alsoReport and no note.
 */
function reportContent(
  { note }: BlockArgs,
  row: StoredBlock,
): Pick<BlockReportArgs, "reason" | "note"> {
  return {
    reason: row.reason,
    note: note === undefined ? row.note : note || null,
  };
}
