import type {
  ReportPriority,
  ReportStatus,
} from '@prisma/client';

export interface ReportListFilter {
  readonly status?: ReportStatus;
  readonly priority?: ReportPriority;
  readonly cursorId?: string;
  readonly limit: number;
}
