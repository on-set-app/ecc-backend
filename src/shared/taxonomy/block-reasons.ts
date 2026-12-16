import type { ReportPriority, ReportReason } from "../dto/report";

// =============================================================================
// Block reasons (round 4 set 3, decision 7; owner's list of 2026-12-16).
// -----------------------------------------------------------------------------
// Why a talent blocked a producer. A code list, not an admin-managed one.
// Array order is the picker order. The reason is stored on the block row and
// shown to admins only, never to the producer.
//
// When the talent also reports, `report` is what the filed report carries:
// its reason, and HIGH where the owner wants it at the top of the queue.
// `priority: null` keeps the report service's own rule (MINOR_SAFETY →
// URGENT, the third open report on a subject → HIGH). A block without a
// reason files BLOCK_WITHOUT_REASON_REPORT.
// =============================================================================

export const BlockReasonValues = [
  "UNPROFESSIONAL",
  "HARASSMENT",
  "SCAM",
  "PAYMENT",
  "UNSAFE",
  "NOT_INTERESTED",
  "OTHER",
] as const;
export type BlockReason = (typeof BlockReasonValues)[number];

export const BlockReasons = {
  Unprofessional: "UNPROFESSIONAL",
  Harassment: "HARASSMENT",
  Scam: "SCAM",
  Payment: "PAYMENT",
  Unsafe: "UNSAFE",
  NotInterested: "NOT_INTERESTED",
  Other: "OTHER",
} as const satisfies Record<string, BlockReason>;

/** The one reason that needs a note (`note`, 1..BLOCK_NOTE_MAX after trim). */
export const BLOCK_REASON_NEEDING_NOTE: BlockReason = BlockReasons.Other;

/** Longest block note, after trimming. */
export const BLOCK_NOTE_MAX = 500;

export interface BlockReportMapping {
  readonly reason: ReportReason;
  /** HIGH, or null for the report service's usual rule. */
  readonly priority: Extract<ReportPriority, "HIGH"> | null;
}

export interface BlockReasonMeta {
  readonly value: BlockReason;
  readonly label: { readonly ar: string; readonly en: string };
  readonly report: BlockReportMapping;
}

const HIGH = "HIGH" as const;

export const BLOCK_REASON_META: readonly BlockReasonMeta[] = [
  {
    value: "UNPROFESSIONAL",
    label: { ar: "تعامل مش احترافي", en: "Unprofessional behaviour" },
    report: { reason: "OTHER", priority: null },
  },
  {
    value: "HARASSMENT",
    label: { ar: "تحرّش أو إساءة", en: "Harassment or abuse" },
    report: { reason: "HARASSMENT", priority: HIGH },
  },
  {
    value: "SCAM",
    label: { ar: "نصب أو طلب مريب", en: "Scam or a suspicious request" },
    report: { reason: "FAKE_PROFILE", priority: null },
  },
  {
    value: "PAYMENT",
    label: { ar: "مشكلة في الفلوس", en: "A payment problem" },
    report: { reason: "OTHER", priority: null },
  },
  {
    value: "UNSAFE",
    label: { ar: "محستش إني في أمان", en: "I didn't feel safe" },
    report: { reason: "OTHER", priority: HIGH },
  },
  {
    value: "NOT_INTERESTED",
    label: { ar: "مش مهتم بشغلهم", en: "Not interested in their work" },
    report: { reason: "OTHER", priority: null },
  },
  {
    value: "OTHER",
    label: { ar: "حاجة تانية", en: "Something else" },
    report: { reason: "OTHER", priority: null },
  },
];

/** What a report filed with a block that gave no reason carries. */
export const BLOCK_WITHOUT_REASON_REPORT: BlockReportMapping = {
  reason: "OTHER",
  priority: null,
};

const META_BY_VALUE: ReadonlyMap<string, BlockReasonMeta> = new Map(
  BLOCK_REASON_META.map((meta) => [meta.value, meta]),
);

export function blockReasonMeta(value: string): BlockReasonMeta | undefined {
  return META_BY_VALUE.get(value);
}

/** Display label; falls back to the wire value for an unknown one. */
export function blockReasonLabel(value: string, lang: "ar" | "en"): string {
  return META_BY_VALUE.get(value)?.label[lang] ?? value;
}

/**
 * The report a block files when the talent also reports (contract §4.3).
 * Takes the stored value, free text: one this build does not know (a
 * retired reason) maps like a block without a reason.
 */
export function blockReportFor(
  reason: string | null | undefined,
): BlockReportMapping {
  if (!reason) return BLOCK_WITHOUT_REASON_REPORT;
  return META_BY_VALUE.get(reason)?.report ?? BLOCK_WITHOUT_REASON_REPORT;
}
