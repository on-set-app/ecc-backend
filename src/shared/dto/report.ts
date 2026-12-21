import { z } from "zod";

import { ModerationReason } from "./admin-moderation";
import { actionConsentsInput } from "./consent";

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

// Round 4 set 3: where a report came from. DIRECT is POST /v1/reports; BLOCK
// is a block filed with alsoReport (it carries the block reason).
export const ReportSourceValues = ["DIRECT", "BLOCK"] as const;
export type ReportSource = (typeof ReportSourceValues)[number];

export const ReportSources = {
  Direct: "DIRECT",
  Block: "BLOCK",
} as const satisfies Record<string, ReportSource>;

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
  // UX phase B5: the report screen's tick, stored with a new report.
  consents: actionConsentsInput("REPORT").optional(),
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
  /** Round 4 set 3 follow-up: only DIRECT or only BLOCK reports; absent = both. */
  source: z.enum(ReportSourceValues).optional(),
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

// QA 2026-11-02: `reason` is what the subject is told (warning text, or why
// their content was hidden). Required for RESOLVE_WARN and
// RESOLVE_HIDE_SUBJECT; trimmed, so whitespace-only fails. `resolutionNote`
// stays internal.
export const ResolveReportInput = z
  .object({
    action: z.enum(ReportResolutionActionValues),
    resolutionNote: z.string().trim().max(500).optional(),
    reason: ModerationReason.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.action !== "DISMISS" && !value.reason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reason"],
        message: `${value.action} requires a reason the subject will see`,
      });
    }
  });
export type ResolveReportInput = z.infer<typeof ResolveReportInput>;

// --- Admin queue rows (QA 2026-11-02) ----------------------------------------
// The drawer needs who filed it and what was reported, without a second
// lookup per row.

export const AdminReportReporter = z.object({
  userId: z.string(),
  role: z.string(),
  /** Talent displayName / producer companyName / legal name, in that order. */
  displayName: z.string().nullable(),
  phone: z.string().nullable(),
});
export type AdminReportReporter = z.infer<typeof AdminReportReporter>;

export const AdminReportSubject = z.object({
  exists: z.boolean(),
  /** Profile name, project title, or "Message" for a message. */
  title: z.string().nullable(),
  /** Short preview of the reported content (bio, description, message). */
  excerpt: z.string().nullable(),
  /** The person behind it — the admin "Open subject" target for profiles/messages. */
  ownerUserId: z.string().nullable(),
  /** Set for PROJECT subjects — "Open subject" goes to the project review page. */
  projectId: z.string().nullable(),
  hiddenAt: z.string().datetime().nullable(),
});
export type AdminReportSubject = z.infer<typeof AdminReportSubject>;

export const AdminReportView = ReportView.extend({
  reporter: AdminReportReporter.nullable(),
  subject: AdminReportSubject,
  /** Round 4 set 3: DIRECT for POST /v1/reports, BLOCK for a block's report. */
  source: z.enum(ReportSourceValues),
  /**
   * The block reason, on a report a block filed or matched, when the block
   * gave one; else null. Free text on purpose (reasons change over time):
   * label it with blockReasonLabel, which falls back to the raw value.
   */
  blockReason: z.string().nullable(),
});
export type AdminReportView = z.infer<typeof AdminReportView>;

export type AdminReportListResult = {
  items: AdminReportView[];
  nextCursor: string | null;
};
