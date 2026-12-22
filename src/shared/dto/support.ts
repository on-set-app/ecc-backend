import { z } from "zod";

import { UserRoleValues } from "../enums";

import { SafeTextField } from "./safe-text";

// =============================================================================
// Support requests (UX phase B8, docs/ux-phase/B8-settings.md).
// -----------------------------------------------------------------------------
// App: POST /v1/support — "Contact support" from settings, any signed-in
// TALENT or PRODUCER account.
// Admin: GET /v1/admin/support-requests[/:id] and POST …/:id/resolve. A
// support request accuses no one, so it is not in the moderation queue.
//
// Mirror in ecc-mobile/src/shared/dto/support.ts (the app half) and in
// ecc-admin via `yarn sync:shared` (the admin half).
// =============================================================================

export const SUPPORT_SUBJECT_MIN = 3;
export const SUPPORT_SUBJECT_MAX = 120;
export const SUPPORT_MESSAGE_MIN = 10;
export const SUPPORT_MESSAGE_MAX = 2000;

/**
 * Per account, counted on the stored requests over a sliding window. Over
 * either one: 429 RATE_LIMITED with params.retryAfterSeconds (and a
 * Retry-After header), the same answer as the API's request limiter.
 */
export const SUPPORT_REQUESTS_PER_HOUR = 3;
export const SUPPORT_REQUESTS_PER_DAY = 10;

export const SupportRequestStatusValues = ["OPEN", "RESOLVED"] as const;
export type SupportRequestStatus = (typeof SupportRequestStatusValues)[number];

/**
 * `POST /v1/support`. Both fields are trimmed after control, bidi and
 * invisible characters are stripped; the subject is one line, the message
 * keeps its line breaks. Contact details in either are redacted before the
 * row is stored (the answer shows the stored text).
 */
export const CreateSupportRequestInput = z.object({
  subject: SafeTextField(SUPPORT_SUBJECT_MIN, SUPPORT_SUBJECT_MAX, {
    multiline: false,
  }),
  message: SafeTextField(SUPPORT_MESSAGE_MIN, SUPPORT_MESSAGE_MAX),
});
export type CreateSupportRequestInput = z.infer<
  typeof CreateSupportRequestInput
>;

/** The requester's receipt (201): the stored, redacted text. */
export const SupportRequestView = z.object({
  id: z.string(),
  subject: z.string(),
  message: z.string(),
  status: z.enum(SupportRequestStatusValues),
  createdAt: z.string().datetime(),
});
export type SupportRequestView = z.infer<typeof SupportRequestView>;

// --- Admin -------------------------------------------------------------------

export const AdminSupportRequestListQuery = z.object({
  /** Absent = every status. */
  status: z.enum(SupportRequestStatusValues).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type AdminSupportRequestListQuery = z.infer<
  typeof AdminSupportRequestListQuery
>;

export const AdminSupportRequester = z.object({
  userId: z.string(),
  role: z.enum(UserRoleValues),
  /** Talent displayName / producer companyName / legal name, in that order. */
  name: z.string().nullable(),
  email: z.string().nullable(),
});
export type AdminSupportRequester = z.infer<typeof AdminSupportRequester>;

export const AdminSupportRequestView = z.object({
  id: z.string(),
  subject: z.string(),
  message: z.string(),
  /** True when contact details were redacted from the subject or message. */
  flagged: z.boolean(),
  status: z.enum(SupportRequestStatusValues),
  createdAt: z.string().datetime(),
  resolvedAt: z.string().datetime().nullable(),
  /** The admin who resolved it; null while OPEN or once that admin is gone. */
  resolvedBy: z
    .object({ userId: z.string(), email: z.string().nullable() })
    .nullable(),
  /** Internal; never shown to the requester. */
  resolutionNote: z.string().nullable(),
  requester: AdminSupportRequester,
});
export type AdminSupportRequestView = z.infer<typeof AdminSupportRequestView>;

export type AdminSupportRequestListResult = {
  items: AdminSupportRequestView[];
  nextCursor: string | null;
};

/** `POST /v1/admin/support-requests/:id/resolve`. */
export const ResolveSupportRequestInput = z.object({
  note: z.string().trim().max(500).optional(),
});
export type ResolveSupportRequestInput = z.infer<
  typeof ResolveSupportRequestInput
>;
