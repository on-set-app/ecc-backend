import { z } from "zod";

// =============================================================================
// Reports + safety queue DTOs.
// -----------------------------------------------------------------------------
// User-facing: CreateReportInput + ReportView (own report receipt).
// Admin-facing: ReportListQuery + ReportListResult + ResolveReportInput.
//
// Mirror in ecc-mobile/src/shared/dto/report.ts when shipping to mobile.
// =============================================================================

export const ReportSubjectTypeValues = [
  "TALENT_PROFILE",
  "PRODUCER_PROFILE",
  "PROJECT",
  "MESSAGE",
] as const;
export type ReportSubjectType = (typeof ReportSubjectTypeValues)[number];

export const ReportReasonValues = [
  "SPAM",
  "HARASSMENT",
  "FAKE_PROFILE",
  "OFF_PLATFORM_CONTACT",
  "INAPPROPRIATE_CONTENT",
  "MINOR_SAFETY",
  "OTHER",
] as const;
export type ReportReason = (typeof ReportReasonValues)[number];

export const ReportStatusValues = [
  "OPEN",
  "REVIEWING",
  "RESOLVED",
  "DISMISSED",
] as const;
export type ReportStatus = (typeof ReportStatusValues)[number];

export const ReportPriorityValues = ["NORMAL", "HIGH", "URGENT"] as const;
export type ReportPriority = (typeof ReportPriorityValues)[number];

export const ReportResolutionActionValues = [
  "DISMISS",
  "RESOLVE_HIDE_SUBJECT",
  "RESOLVE_WARN",
] as const;
export type ReportResolutionAction =
  (typeof ReportResolutionActionValues)[number];

export const CreateReportInput = z.object({
  subjectType: z.enum(ReportSubjectTypeValues),
  subjectId: z.string().trim().min(1).max(64),
  reason: z.enum(ReportReasonValues),
  notes: z.string().trim().max(1000).optional(),
});
export type CreateReportInput = z.infer<typeof CreateReportInput>;

export const ReportView = z.object({
  id: z.string(),
  subjectType: z.enum(ReportSubjectTypeValues),
  subjectId: z.string(),
  reason: z.enum(ReportReasonValues),
  notes: z.string().nullable(),
  flagged: z.boolean(),
  status: z.enum(ReportStatusValues),
  priority: z.enum(ReportPriorityValues),
  createdAt: z.string().datetime(),
  resolvedAt: z.string().datetime().nullable(),
  resolutionNote: z.string().nullable(),
});
export type ReportView = z.infer<typeof ReportView>;

export const ReportListQuery = z.object({
  status: z.enum(ReportStatusValues).optional(),
  priority: z.enum(ReportPriorityValues).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ReportListQuery = z.infer<typeof ReportListQuery>;

export const ReportListResult = z.object({
  items: z.array(z.lazy(() => ReportView)),
  nextCursor: z.string().nullable(),
});
export type ReportListResult = {
  items: ReportView[];
  nextCursor: string | null;
};

export const ResolveReportInput = z.object({
  action: z.enum(ReportResolutionActionValues),
  resolutionNote: z.string().trim().max(500).optional(),
});
export type ResolveReportInput = z.infer<typeof ResolveReportInput>;
