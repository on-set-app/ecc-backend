import type {
  ReportPriority,
  ReportSource,
  ReportStatus,
} from "@prisma/client";

export interface ReportListFilter {
  readonly status?: ReportStatus;
  readonly priority?: ReportPriority;
  readonly source?: ReportSource;
  readonly cursorId?: string;
  readonly limit: number;
}
