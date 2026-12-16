import type { Prisma } from "@prisma/client";

import { ReportSources, blockReportFor, type BlockReason } from "@shared";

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
// reporter and subject (the existing one's id is returned, the block does not
// fail), notes redacted and flagged like any report, and the usual
// auto-priority — raised to HIGH where the block reason asks for it
// (HARASSMENT, UNSAFE). The row says it came from a block and carries the
// block reason, so moderation sees why.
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
  readonly reason: BlockReason | null;
  readonly note: string | null;
}

/** Files the block's report, or matches the open one. Returns its id. */
export async function fileBlockReport(
  tx: Prisma.TransactionClient,
  args: BlockReportArgs,
): Promise<string> {
  const subject = { subjectType: SUBJECT_TYPE, subjectId: args.producerId };
  const existing = await tx.report.findFirst({
    where: {
      reporterId: args.reporterUserId,
      ...subject,
      status: { in: [...UNDECIDED_REPORT_STATUSES] },
    },
    select: { id: true },
  });
  if (existing) return existing.id;

  const mapping = blockReportFor(args.reason);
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
