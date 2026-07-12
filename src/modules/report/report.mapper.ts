import type { Report } from '@prisma/client';

import type {
  ReportPriority,
  ReportReason,
  ReportStatus,
  ReportSubjectType,
  ReportView,
} from '@shared';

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
