import { z } from "zod";
import {
  TAPE_LIMIT_SEC_MAX,
  TAPE_LIMIT_SEC_MIN,
  TAPE_VERIFIED_LADDER_MAX,
} from "../constants/tape";
import { TapeRequestStatusValues } from "../enums";
import { MEDIA_MAX_VIDEO_DURATION_MS } from "./media";

// =============================================================================
// Self-tape request DTOs — Sprint 11.
// -----------------------------------------------------------------------------
// A producer asks an applicant for an audition tape with a brief
// (instructions), optional scene text (sides) and an optional due date.
// The talent uploads the video via the media presign flow (purpose TAPE,
// key under talent/{talentId}/tape/) and submits, or declines with an
// optional reason. The producer can cancel while still REQUESTED. Tapes
// never become MediaAsset rows — the URLs live on the TapeRequest only.
// =============================================================================

export const TAPE_INSTRUCTIONS_MAX_LENGTH = 1000;
export const TAPE_SIDES_MAX_LENGTH = 2000;
export const TAPE_DECLINE_REASON_MAX_LENGTH = 300;
export const TAPE_LIST_DEFAULT_LIMIT = 20;
export const TAPE_LIST_MAX_LIMIT = 50;

// R2 key segment for tape uploads: talent/{talentId}/tape/{ulid}.{ext}.
// Mirrors MEDIA_THUMB_KEY_SEGMENT — the segment is the ownership boundary
// checked on submit.
export const TAPE_KEY_SEGMENT = "tape";

export const CreateTapeRequestInput = z.object({
  instructions: z.string().trim().min(1).max(TAPE_INSTRUCTIONS_MAX_LENGTH),
  sides: z.string().trim().min(1).max(TAPE_SIDES_MAX_LENGTH).optional(),
  // ISO datetime string; the service converts to Date at the boundary.
  // Q1.5 (QA F-15): a request that is already overdue on arrival is a bug,
  // not a deadline.
  dueAt: z
    .string()
    .datetime()
    .refine((iso) => new Date(iso).getTime() > Date.now(), {
      message: "dueAt must be in the future",
    })
    .optional(),
  // ON-SET Phase 5: how long the talent's take may run. Omitted means the
  // service default (TAPE_LIMIT_SEC_DEFAULT); the view always emits a
  // resolved number so no client reimplements the fallback.
  tapeLimitSec: z
    .number()
    .int()
    .min(TAPE_LIMIT_SEC_MIN)
    .max(TAPE_LIMIT_SEC_MAX)
    .optional(),
});
export type CreateTapeRequestInput = z.infer<typeof CreateTapeRequestInput>;

export const SubmitTapeInput = z.object({
  // R2 object key returned by the presign flow (purpose TAPE). Must live
  // under the caller's talent/{talentId}/tape/ prefix.
  tapeKey: z.string().trim().min(1),
  // Optional poster thumbnail key (purpose THUMBNAIL) under
  // talent/{talentId}/thumb/.
  thumbKey: z.string().trim().min(1).optional(),
  // QA 2026-11-02: required. Omitting it skipped the producer's length
  // limit entirely.
  durationMs: z.number().int().positive().max(MEDIA_MAX_VIDEO_DURATION_MS),
});
export type SubmitTapeInput = z.infer<typeof SubmitTapeInput>;

export const DeclineTapeInput = z.object({
  reason: z
    .string()
    .trim()
    .min(1)
    .max(TAPE_DECLINE_REASON_MAX_LENGTH)
    .optional(),
});
export type DeclineTapeInput = z.infer<typeof DeclineTapeInput>;

export const ListTapeRequestsQuery = z.object({
  // ON-SET Phase 5: the Tapes hub needs a "Sent" list as well as the open
  // inbox. Omitted keeps the Sprint 11 behaviour (REQUESTED only) so every
  // existing caller is unaffected.
  status: z.enum(TapeRequestStatusValues).optional(),
  cursor: z.string().optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(TAPE_LIST_MAX_LIMIT)
    .default(TAPE_LIST_DEFAULT_LIMIT),
});
export type ListTapeRequestsQuery = z.infer<typeof ListTapeRequestsQuery>;

// Role + producer + talent context embedded so both sides can render a
// tape-request card without extra round-trips.
export const TapeRequestRolePreview = z.object({
  id: z.string(),
  title: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
});
export type TapeRequestRolePreview = z.infer<typeof TapeRequestRolePreview>;

export const TapeRequestProducerPreview = z.object({
  id: z.string(),
  companyName: z.string(),
  verified: z.boolean(),
});
export type TapeRequestProducerPreview = z.infer<
  typeof TapeRequestProducerPreview
>;

export const TapeRequestTalentPreview = z.object({
  id: z.string(),
  displayName: z.string(),
  primaryPhotoUrl: z.string().nullable(),
});
export type TapeRequestTalentPreview = z.infer<typeof TapeRequestTalentPreview>;

// ON-SET Phase 5: the auto-slate card rendered above the player. Built
// SERVER-SIDE at submit and frozen — it is a record of who the talent was
// on the day they taped, so later profile edits must not rewrite it. Never
// accepted from a client: a talent-authored slate would be an unverified
// claim rendered with the platform's authority.
export const TapeSlateSnapshot = z.object({
  name: z.string(),
  heightCm: z.number().int().nullable(),
  // Null when the talent hides their age or has no date of birth on file.
  age: z.number().int().nullable(),
  city: z.string().nullable(),
  // Filled trust slots out of TAPE_VERIFIED_LADDER_MAX. Slot 4 (government
  // ID) is unreachable until Phase 6 — do not write copy implying otherwise.
  verifiedCount: z.number().int().min(0).max(TAPE_VERIFIED_LADDER_MAX),
  // Completed bookings on the platform. Deliberately NOT self-declared
  // external credits — those carry a "not verified by ON-SET" disclaimer
  // and putting them on a slate would launder them into platform-vouched.
  creditsCount: z.number().int().min(0),
  capturedAt: z.string().datetime(),
});
export type TapeSlateSnapshot = z.infer<typeof TapeSlateSnapshot>;

export const TapeRequestView = z.object({
  id: z.string(),
  applicationId: z.string(),
  talentId: z.string(),
  producerId: z.string(),
  status: z.enum(TapeRequestStatusValues),
  instructions: z.string(),
  sides: z.string().nullable(),
  dueAt: z.string().datetime().nullable(),
  // ON-SET Phase 5: RESOLVED length cap — never null on the wire even though
  // the column is nullable.
  tapeLimitSec: z.number().int(),
  // ⚠️ ON-SET Phase 5: these are SHORT-LIVED SIGNED URLs minted per read,
  // valid for TAPE_STREAM_TTL_SECONDS — not durable links. Do not cache them
  // past that window, do not persist them, do not hand them to a third
  // party. They are null for any caller who is not the owning talent or the
  // owning producer, and null once the tape has passed retention.
  videoUrl: z.string().nullable(),
  thumbUrl: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  declineReason: z.string().nullable(),
  createdAt: z.string().datetime(),
  submittedAt: z.string().datetime().nullable(),
  declinedAt: z.string().datetime().nullable(),
  cancelledAt: z.string().datetime().nullable(),
  // ON-SET Phase 5. Null until submitted.
  slate: TapeSlateSnapshot.nullable(),
  // First producer playback. Drives the "watched" receipt on the talent's
  // Sent tab. Write-once — a rewatch must not move it.
  watchedAt: z.string().datetime().nullable(),
  // submittedAt + TAPE_RETENTION_DAYS. After this the media is deleted and
  // videoUrl/thumbUrl go null; the request row itself survives.
  expiresAt: z.string().datetime().nullable(),
  role: TapeRequestRolePreview.nullable(),
  producer: TapeRequestProducerPreview.nullable(),
  talent: TapeRequestTalentPreview.nullable(),
});
export type TapeRequestView = z.infer<typeof TapeRequestView>;

export const TapeRequestListResult = z.object({
  items: z.array(TapeRequestView),
  nextCursor: z.string().nullable(),
});
export type TapeRequestListResult = z.infer<typeof TapeRequestListResult>;
