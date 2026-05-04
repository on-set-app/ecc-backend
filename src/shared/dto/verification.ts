import { z } from 'zod';
import { VerificationKindValues, VerificationStatusValues } from '../enums';

// Producer-side: submit a new verification request.
// Either documentUrl is a real URL the producer pasted (PORTFOLIO_URL,
// REFERENCE) or it's the public URL the media-pipe returned for a uploaded
// document (FILM_SYNDICATE / COMMERCIAL_REGISTRY scans).
export const CreateVerificationInput = z.object({
  kind: z.enum(VerificationKindValues),
  documentUrl: z.string().trim().url().max(2048),
  // Optional free-text "what should we look at" hint, e.g. an IMDb credit
  // ID for PORTFOLIO_URL or a contact name for REFERENCE.
  note: z.string().trim().max(500).optional(),
});
export type CreateVerificationInput = z.infer<typeof CreateVerificationInput>;

export const VerificationView = z.object({
  id: z.string(),
  kind: z.enum(VerificationKindValues),
  documentUrl: z.string(),
  note: z.string().nullable(),
  status: z.enum(VerificationStatusValues),
  reviewedAt: z.string().datetime().nullable(),
  reviewedBy: z.string().nullable(),
  expiresAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  // Reviewer-supplied reason on REJECTED. PENDING/APPROVED → null.
  rejectionReason: z.string().nullable(),
});
export type VerificationView = z.infer<typeof VerificationView>;

// Admin-only: list filter.
export const ListVerificationsQuery = z.object({
  status: z.enum(VerificationStatusValues).optional(),
});
export type ListVerificationsQuery = z.infer<typeof ListVerificationsQuery>;

// Admin-only: rejection requires a reason so the producer knows what to fix.
export const RejectVerificationInput = z.object({
  reason: z.string().trim().min(2).max(500),
});
export type RejectVerificationInput = z.infer<typeof RejectVerificationInput>;
