import type {
  ReportPriority,
  ReportReason,
  ReportStatus,
} from "@prisma/client";

// =============================================================================
// Report rules shared by the two ways a report is filed: POST /v1/reports
// (ReportService.submit) and a block with alsoReport (round 4 set 3,
// talent/block/block-report.ts). One copy, so both file the same priority.
//
// Auto-priority on submit:
//   - MINOR_SAFETY → URGENT (always)
//   - 3rd+ OPEN report on same subject → HIGH (also bumps existing
//     NORMAL rows on the same subject so the queue groups them)
//   - UX phase B8: SUSPICIOUS_CASTING → at least HIGH (a fake casting call is
//     how scams and worse reach talent; it waits in the queue like a 3rd
//     report would). It still counts toward the subject threshold.
//   - UX phase B8: a GENERAL report has no subject, so no count and no bump:
//     its reason alone decides (generalReportPriority).
// =============================================================================

export const HIGH_PRIORITY_REPORT_THRESHOLD = 3;

/**
 * Still undecided. Matches the partial unique index
 * Report_reporter_subject_open_key: one such report per reporter and subject.
 */
export const UNDECIDED_REPORT_STATUSES: readonly ReportStatus[] = [
  "OPEN",
  "REVIEWING",
];

/** The least priority a reason files at (absent: the usual rule decides). */
export const REPORT_REASON_PRIORITY_FLOOR: Readonly<
  Partial<Record<ReportReason, ReportPriority>>
> = {
  MINOR_SAFETY: "URGENT",
  SUSPICIOUS_CASTING: "HIGH",
};

export interface AutoPriority {
  readonly priority: ReportPriority;
  /** Bump the subject's other OPEN NORMAL reports to HIGH as well. */
  readonly bumpSubject: boolean;
}

/** The report service's usual rule, from the subject's OPEN count before this one. */
export function autoReportPriority(
  reason: ReportReason,
  existingOpenCount: number,
): AutoPriority {
  if (reason === "MINOR_SAFETY") {
    return { priority: "URGENT", bumpSubject: false };
  }
  const floor = REPORT_REASON_PRIORITY_FLOOR[reason] ?? null;
  if (existingOpenCount + 1 >= HIGH_PRIORITY_REPORT_THRESHOLD) {
    return { priority: atLeastPriority("HIGH", floor), bumpSubject: true };
  }
  return { priority: atLeastPriority("NORMAL", floor), bumpSubject: false };
}

/** UX phase B8: a GENERAL report's priority, from its reason alone. */
export function generalReportPriority(reason: ReportReason): ReportPriority {
  return autoReportPriority(reason, 0).priority;
}

const PRIORITY_RANK: Record<ReportPriority, number> = {
  NORMAL: 0,
  HIGH: 1,
  URGENT: 2,
};

/** The more urgent of two priorities; a null floor changes nothing. */
export function atLeastPriority(
  priority: ReportPriority,
  floor: ReportPriority | null,
): ReportPriority {
  if (!floor) return priority;
  return PRIORITY_RANK[floor] > PRIORITY_RANK[priority] ? floor : priority;
}
