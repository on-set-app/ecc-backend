import type { Report } from "@prisma/client";

import type {
  AdminReportView,
  BlockReason,
  ReportPriority,
  ReportReason,
  ReportSource,
  ReportStatus,
  ReportSubjectType,
  ReportView,
} from "@shared";

export function toReportView(row: Report): ReportView {
  return {
    id: row.id,
    subjectType: row.subjectType as ReportSubjectType,
    subjectId: row.subjectId,
    reason: row.reason as ReportReason,
    notes: row.notes ?? null,
    flagged: row.flagged,
    status: row.status as ReportStatus,
    priority: row.priority as ReportPriority,
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    resolutionNote: row.resolutionNote ?? null,
  };
}

/** Round 4 set 3: where an admin queue row came from, and the block reason. */
export function toAdminReportFields(
  row: Pick<Report, "source" | "blockReason">,
): Pick<AdminReportView, "source" | "blockReason"> {
  return {
    source: row.source as ReportSource,
    blockReason: (row.blockReason as BlockReason | null) ?? null,
  };
}
