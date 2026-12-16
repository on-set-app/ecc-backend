import type { Prisma, ReportPriority } from "@prisma/client";

import { ReportSources, blockReportFor } from "@shared";

import { sanitizeMessageBody } from "../../../common/anti-leakage/anti-leakage";
import {
  UNDECIDED_REPORT_STATUSES,
  atLeastPriority,
  autoReportPriority,
} from "../../report/report-rules";

// =============================================================================
// The report a block files with alsoReport (round 4 set 3, contract §4.3).
// -----------------------------------------------------------------------------
// Inside the block's transaction, so a failed block files nothing. The rules
// are POST /v1/reports' own (report-rules.ts): one undecided report per
// reporter and subject, notes redacted and flagged like any report, and the
// usual auto-priority — raised to HIGH where the block reason asks for it
// (HARASSMENT, UNSAFE). The row says it came from a block and carries the
// block reason, so moderation sees why.
//
// When the talent already has an undecided report on this producer, the
// block does not fail and files nothing new: it returns that report's id,
// after raising it to at least the block reason's priority (never lowering
// it) and filling in its blockReason if it has none. Its source, reason and
// notes stay as filed.
//
// The partial unique index can still refuse the insert when the talent's own
// POST /v1/reports lands at the same instant; the transaction then rolls
// back whole and TalentBlockService retries the block once, which finds that
// report here.
// =============================================================================

const SUBJECT_TYPE = "PRODUCER_PROFILE" as const;

export interface BlockReportArgs {
  readonly reporterUserId: string;
  readonly producerId: string;
  /** The block's reason as stored on its row (free text; unknown → OTHER). */
  readonly reason: string | null;
  readonly note: string | null;
}

/** Files the block's report, or matches the open one. Returns its id. */
export async function fileBlockReport(
  tx: Prisma.TransactionClient,
  args: BlockReportArgs,
): Promise<string> {
  const subject = { subjectType: SUBJECT_TYPE, subjectId: args.producerId };
  const mapping = blockReportFor(args.reason);
  const existing = await tx.report.findFirst({
    where: {
      reporterId: args.reporterUserId,
      ...subject,
      status: { in: [...UNDECIDED_REPORT_STATUSES] },
    },
    select: { id: true, priority: true, blockReason: true },
  });
  if (existing) {
    await raiseMatchedReport(tx, existing, args.reason, mapping.priority);
    return existing.id;
  }

  const sanitized = args.note ? sanitizeMessageBody(args.note) : null;
  const openCount = await tx.report.count({
    where: { ...subject, status: "OPEN" },
  });
  const auto = autoReportPriority(mapping.reason, openCount);
  if (auto.bumpSubject) {
    await tx.report.updateMany({
      where: { ...subject, status: "OPEN", priority: "NORMAL" },
      data: { priority: "HIGH" },
    });
  }
  const created = await tx.report.create({
    data: {
      reporterId: args.reporterUserId,
      ...subject,
      reason: mapping.reason,
      notes: sanitized?.body ?? null,
      flagged: (sanitized?.detected.length ?? 0) > 0,
      priority: atLeastPriority(auto.priority, mapping.priority),
      source: ReportSources.Block,
      blockReason: args.reason,
    },
    select: { id: true },
  });
  return created.id;
}

/**
 * The block matched an undecided report instead of filing one: carry the
 * block's weight onto it. Priority only goes up; a blockReason already there
 * (an earlier block's) stays.
 */
async function raiseMatchedReport(
  tx: Prisma.TransactionClient,
  existing: {
    id: string;
    priority: ReportPriority;
    blockReason: string | null;
  },
  reason: string | null,
  floor: ReportPriority | null,
): Promise<void> {
  const priority = atLeastPriority(existing.priority, floor);
  const blockReason = existing.blockReason ?? reason;
  if (priority === existing.priority && blockReason === existing.blockReason) {
    return;
  }
  await tx.report.update({
    where: { id: existing.id },
    data: { priority, blockReason },
  });
}
