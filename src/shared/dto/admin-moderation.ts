import { z } from "zod";

// =============================================================================
// Admin moderation (QA 2026-11-02). Mirror in ecc-admin via `yarn sync:shared`.
// -----------------------------------------------------------------------------
// "Hide the subject" is a reversible hidden state (hiddenAt/hiddenReason/
// hiddenBy), not a soft delete: the owner still sees the item marked hidden,
// public reads skip it, and an admin can unhide it.
// =============================================================================

export const MODERATION_REASON_MIN_LENGTH = 2;
export const MODERATION_REASON_MAX_LENGTH = 500;

/** Trimmed first, so a whitespace-only reason fails the minimum. */
export const ModerationReason = z
  .string()
  .trim()
  .min(MODERATION_REASON_MIN_LENGTH)
  .max(MODERATION_REASON_MAX_LENGTH);

export const HideableSubjectTypeValues = [
  "PROJECT",
  "TALENT_PROFILE",
  "PRODUCER_PROFILE",
] as const;
export type HideableSubjectType = (typeof HideableSubjectTypeValues)[number];

export const HideContentInput = z.object({
  subjectType: z.enum(HideableSubjectTypeValues),
  subjectId: z.string().trim().min(1).max(64),
  reason: ModerationReason,
});
export type HideContentInput = z.infer<typeof HideContentInput>;

export const UnhideContentInput = z.object({
  subjectType: z.enum(HideableSubjectTypeValues),
  subjectId: z.string().trim().min(1).max(64),
});
export type UnhideContentInput = z.infer<typeof UnhideContentInput>;

export const HiddenState = z.object({
  hiddenAt: z.string().datetime().nullable(),
  hiddenReason: z.string().nullable(),
  /** Admin user id. Admin surfaces only. */
  hiddenBy: z.string().nullable(),
});
export type HiddenState = z.infer<typeof HiddenState>;

export const ContentVisibilityView = HiddenState.extend({
  subjectType: z.enum(HideableSubjectTypeValues),
  subjectId: z.string(),
});
export type ContentVisibilityView = z.infer<typeof ContentVisibilityView>;

/**
 * `?hidden=true|false` on admin lists; absent = both. Kept as the literal
 * string (no transform) so the validation pipe's input and output types
 * match; read it with `hiddenFilterValue`.
 */
export const HiddenFilterValues = ["true", "false"] as const;
export const HiddenFilter = z.enum(HiddenFilterValues).optional();
export type HiddenFilter = z.infer<typeof HiddenFilter>;

/** Prisma-agnostic: undefined = no filter, else "is hidden" / "is visible". */
export function hiddenFilterValue(filter: HiddenFilter): boolean | undefined {
  return filter === undefined ? undefined : filter === "true";
}

// --- Audit trail viewer (GET /v1/admin/audit) --------------------------------

export const ADMIN_AUDIT_PAGE_SIZE = 50;
export const ADMIN_AUDIT_MAX_PAGE_SIZE = 100;

export const AdminAuditListQuery = z.object({
  actorId: z.string().trim().min(1).max(64).optional(),
  /** Exact action, e.g. "admin.project_approve". */
  action: z.string().trim().min(1).max(80).optional(),
  subjectType: z.string().trim().min(1).max(40).optional(),
  subjectId: z.string().trim().min(1).max(64).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(ADMIN_AUDIT_MAX_PAGE_SIZE)
    .default(ADMIN_AUDIT_PAGE_SIZE),
});
export type AdminAuditListQuery = z.infer<typeof AdminAuditListQuery>;

export const AdminAuditActor = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  fullName: z.string().nullable(),
  role: z.string(),
});
export type AdminAuditActor = z.infer<typeof AdminAuditActor>;

export const AdminAuditRow = z.object({
  id: z.string(),
  actor: AdminAuditActor.nullable(),
  action: z.string(),
  subjectType: z.string().nullable(),
  subjectId: z.string().nullable(),
  params: z.record(z.string(), z.unknown()).nullable(),
  ip: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type AdminAuditRow = z.infer<typeof AdminAuditRow>;

export const AdminAuditList = z.object({
  items: z.array(AdminAuditRow),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type AdminAuditList = z.infer<typeof AdminAuditList>;

/** Distinct actions, for the viewer's filter dropdown. */
export const AdminAuditFacets = z.object({
  actions: z.array(z.string()),
  actors: z.array(AdminAuditActor),
});
export type AdminAuditFacets = z.infer<typeof AdminAuditFacets>;
