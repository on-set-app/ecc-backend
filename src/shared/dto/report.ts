import { z } from "zod";

import { ErrorCodes } from "../errors/codes";

import { ModerationReason } from "./admin-moderation";
import { addCodedIssue } from "./common";
import { actionConsentsInput } from "./consent";
import { SafeTextField } from "./safe-text";

// =============================================================================
// Reports + safety queue DTOs.
// -----------------------------------------------------------------------------
// User-facing: CreateReportInput + ReportView (own report receipt).
// Admin-facing: ReportListQuery + ReportListResult + ResolveReportInput.
//
// UX phase B8 (docs/ux-phase/B8-settings.md): a GENERAL report is about no
// particular subject (settings, "Report a concern"). It is sent without a
// subjectId, takes one of five reasons, needs notes and the good-faith tick.
// The four targeted types are unchanged.
//
// Mirror in ecc-mobile/src/shared/dto/report.ts when shipping to mobile.
// =============================================================================

/** The subject types that point at something (a subjectId is required). */
export const ReportTargetTypeValues = [
  "TALENT_PROFILE",
  "PRODUCER_PROFILE",
  "PROJECT",
  "MESSAGE",
] as const;
export type ReportTargetType = (typeof ReportTargetTypeValues)[number];

/** UX phase B8: a report about no particular subject; its subjectId is null. */
export const REPORT_SUBJECT_GENERAL = "GENERAL" as const;

export const ReportSubjectTypeValues = [
  ...ReportTargetTypeValues,
  REPORT_SUBJECT_GENERAL,
] as const;
export type ReportSubjectType = (typeof ReportSubjectTypeValues)[number];

/**
 * The reasons a targeted report takes: exactly the shipped list. UX phase B8
 * keeps the two new reasons to GENERAL reports, so an installed build never
 * reads one back (a repeat report answers with the open one, reason and all).
 */
export const TargetedReportReasonValues = [
  "SPAM",
  "HARASSMENT",
  "FAKE_PROFILE",
  "OFF_PLATFORM_CONTACT",
  "INAPPROPRIATE_CONTENT",
  "MINOR_SAFETY",
  "OTHER",
] as const;

export const ReportReasonValues = [
  ...TargetedReportReasonValues,
  // UX phase B8: GENERAL reports only (GeneralReportReasonValues).
  "SUSPICIOUS_CASTING",
  "PRIVACY_CONCERN",
] as const;
export type ReportReason = (typeof ReportReasonValues)[number];

/**
 * UX phase B8: the reasons a GENERAL report takes, in the order of the
 * settings screen's list. The app's labels map to them as:
 *   Suspicious casting                  → SUSPICIOUS_CASTING
 *   Harassment or inappropriate contact → HARASSMENT
 *   Misleading profile                  → FAKE_PROFILE
 *   Privacy concern                     → PRIVACY_CONCERN
 *   Other                               → OTHER
 */
export const GeneralReportReasonValues = [
  "SUSPICIOUS_CASTING",
  "HARASSMENT",
  "FAKE_PROFILE",
  "PRIVACY_CONCERN",
  "OTHER",
] as const satisfies readonly ReportReason[];
export type GeneralReportReason = (typeof GeneralReportReasonValues)[number];

export const REPORT_NOTES_MAX = 1000;
/** UX phase B8: a GENERAL report's notes (the description) are required. */
export const GENERAL_REPORT_NOTES_MIN = 10;
/**
 * UX phase B8: GENERAL reports per account per 24 hours (sliding, counted on
 * the stored rows). Over it: 429 RATE_LIMITED with params.retryAfterSeconds.
 * Targeted reports are not counted: the one-open-report-per-subject rule
 * already bounds them.
 */
export const GENERAL_REPORTS_PER_DAY = 5;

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

/** A report against one subject: exactly what every shipped build sends. */
export const TargetedReportInput = z.object({
  subjectType: z.enum(ReportTargetTypeValues),
  subjectId: z.string().trim().min(1).max(64),
  reason: z.enum(TargetedReportReasonValues),
  // UX phase B8: invisible and bidi characters are stripped before the
  // length check and the contact filter (as support's text); a note that is
  // only such characters reads as no note, as a blank one always has.
  notes: SafeTextField(0, REPORT_NOTES_MAX).optional(),
  // UX phase B5: the report screen's tick, stored with a new report.
  consents: actionConsentsInput("REPORT").optional(),
});
export type TargetedReportInput = z.infer<typeof TargetedReportInput>;

/**
 * UX phase B8: "Report a concern". No subjectId (sending one, even null, is a
 * 400), one of the five reasons, notes of 10–1000 characters (redacted and
 * flagged like any report's), and the good-faith tick (checked below).
 */
export const GeneralReportInput = z.object({
  subjectType: z.literal(REPORT_SUBJECT_GENERAL),
  subjectId: z
    .never({ invalid_type_error: "A GENERAL report has no subjectId" })
    .optional(),
  reason: z.enum(GeneralReportReasonValues),
  notes: SafeTextField(GENERAL_REPORT_NOTES_MIN, REPORT_NOTES_MAX),
  consents: actionConsentsInput("REPORT").optional(),
});
export type GeneralReportInput = z.infer<typeof GeneralReportInput>;

/** The tick a GENERAL report cannot be filed without. */
export const GENERAL_REPORT_REQUIRED_TICK = "REPORT_GOOD_FAITH" as const;

export const CreateReportInput = z
  .discriminatedUnion("subjectType", [TargetedReportInput, GeneralReportInput])
  .superRefine((value, ctx) => {
    // No shipped build sends GENERAL, so requiring the tick breaks nothing;
    // targeted reports keep it optional (B5).
    if (
      value.subjectType === REPORT_SUBJECT_GENERAL &&
      !value.consents?.some((c) => c.kind === GENERAL_REPORT_REQUIRED_TICK)
    ) {
      addCodedIssue(
        ctx,
        ["consents"],
        ErrorCodes.CONSENT_REQUIRED,
        `A GENERAL report needs the ${GENERAL_REPORT_REQUIRED_TICK} tick`,
      );
    }
  });
export type CreateReportInput = z.infer<typeof CreateReportInput>;

export const ReportView = z.object({
  id: z.string(),
  subjectType: z.enum(ReportSubjectTypeValues),
  /** UX phase B8: null only on a GENERAL report (no shipped build files one). */
  subjectId: z.string().nullable(),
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
  /**
   * Update 5, on a MESSAGE subject only (absent on the others): what its
   * sender did to it. `excerpt` above is the current text, or the deleted
   * text once deleted, so the queue still shows what was reported. Admins
   * only; neither side of the chat ever reads these texts.
   */
  message: z
    .object({
      editedAt: z.string().datetime().nullable(),
      deletedAt: z.string().datetime().nullable(),
      /** The text the message had when its sender deleted it. */
      deletedText: z.string().nullable(),
      /** The texts its edits replaced, oldest (the original) first. */
      previousTexts: z.array(
        z.object({ text: z.string(), replacedAt: z.string().datetime() }),
      ),
    })
    .optional(),
});
export type AdminReportSubject = z.infer<typeof AdminReportSubject>;

export const AdminReportView = ReportView.extend({
  reporter: AdminReportReporter.nullable(),
  /** UX phase B8: null on a GENERAL report, which has no subject to preview. */
  subject: AdminReportSubject.nullable(),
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
