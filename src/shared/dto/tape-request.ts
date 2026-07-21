import { z } from 'zod';
import { TapeRequestStatusValues } from '../enums';
import { MEDIA_MAX_VIDEO_DURATION_MS } from './media';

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
export const TAPE_KEY_SEGMENT = 'tape';

export const CreateTapeRequestInput = z.object({
  instructions: z.string().trim().min(1).max(TAPE_INSTRUCTIONS_MAX_LENGTH),
  sides: z.string().trim().min(1).max(TAPE_SIDES_MAX_LENGTH).optional(),
  // ISO datetime string; the service converts to Date at the boundary.
  dueAt: z.string().datetime().optional(),
});
export type CreateTapeRequestInput = z.infer<typeof CreateTapeRequestInput>;

export const SubmitTapeInput = z.object({
  // R2 object key returned by the presign flow (purpose TAPE). Must live
  // under the caller's talent/{talentId}/tape/ prefix.
  tapeKey: z.string().trim().min(1),
  // Optional poster thumbnail key (purpose THUMBNAIL) under
  // talent/{talentId}/thumb/.
  thumbKey: z.string().trim().min(1).optional(),
  durationMs: z
    .number()
    .int()
    .positive()
    .max(MEDIA_MAX_VIDEO_DURATION_MS)
    .optional(),
});
export type SubmitTapeInput = z.infer<typeof SubmitTapeInput>;

export const DeclineTapeInput = z.object({
  reason: z.string().trim().min(1).max(TAPE_DECLINE_REASON_MAX_LENGTH).optional(),
});
export type DeclineTapeInput = z.infer<typeof DeclineTapeInput>;

export const ListTapeRequestsQuery = z.object({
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
export type TapeRequestProducerPreview = z.infer<typeof TapeRequestProducerPreview>;

export const TapeRequestTalentPreview = z.object({
  id: z.string(),
  displayName: z.string(),
  primaryPhotoUrl: z.string().nullable(),
});
export type TapeRequestTalentPreview = z.infer<typeof TapeRequestTalentPreview>;

export const TapeRequestView = z.object({
  id: z.string(),
  applicationId: z.string(),
  talentId: z.string(),
  producerId: z.string(),
  status: z.enum(TapeRequestStatusValues),
  instructions: z.string(),
  sides: z.string().nullable(),
  dueAt: z.string().datetime().nullable(),
  videoUrl: z.string().nullable(),
  thumbUrl: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  declineReason: z.string().nullable(),
  createdAt: z.string().datetime(),
  submittedAt: z.string().datetime().nullable(),
  declinedAt: z.string().datetime().nullable(),
  cancelledAt: z.string().datetime().nullable(),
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
