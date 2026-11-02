import { z } from "zod";
import {
  InvitationStatusValues,
  PayStatusValues,
  TalentCategoryValues,
} from "../enums";

import { ConflictInfo } from "./availability";

// =============================================================================
// Invitation DTOs — Sprint 10 (invite-to-apply).
// -----------------------------------------------------------------------------
// A producer invites a talent to apply to one of their open roles.
// Acceptance is implicit: applying to the role marks the invitation
// ACCEPTED (handled by an application.submitted listener). Talent can
// explicitly decline. One invitation ever per (role, talent).
// =============================================================================

export const INVITATION_NOTE_MAX_LENGTH = 300;
export const INVITATION_LIST_DEFAULT_LIMIT = 20;
export const INVITATION_LIST_MAX_LIMIT = 50;

export const CreateInvitationInput = z.object({
  roleId: z.string().trim().min(1),
  talentId: z.string().trim().min(1),
  note: z.string().trim().min(1).max(INVITATION_NOTE_MAX_LENGTH).optional(),
});
export type CreateInvitationInput = z.infer<typeof CreateInvitationInput>;

export const ListInvitationsQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(INVITATION_LIST_MAX_LIMIT)
    .default(INVITATION_LIST_DEFAULT_LIMIT),
});
export type ListInvitationsQuery = z.infer<typeof ListInvitationsQuery>;

// Role + producer context embedded for the talent-side list — enough to
// render an invite card without extra round-trips.
export const InvitationRolePreview = z.object({
  id: z.string(),
  title: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  category: z.enum(TalentCategoryValues),
  payStatus: z.enum(PayStatusValues),
  payAmountEgp: z.number().int().nullable(),
});
export type InvitationRolePreview = z.infer<typeof InvitationRolePreview>;

export const InvitationProducerPreview = z.object({
  id: z.string(),
  companyName: z.string(),
  verified: z.boolean(),
});
export type InvitationProducerPreview = z.infer<
  typeof InvitationProducerPreview
>;

export const InvitationView = z.object({
  id: z.string(),
  roleId: z.string(),
  talentId: z.string(),
  producerId: z.string(),
  status: z.enum(InvitationStatusValues),
  note: z.string().nullable(),
  createdAt: z.string().datetime(),
  respondedAt: z.string().datetime().nullable(),
  role: InvitationRolePreview.nullable(),
  producer: InvitationProducerPreview.nullable(),
  /**
   * ON-SET Phase 8 — what applying to this role would collide with. Null on
   * producer-side reads (not computed); see BookingView.conflict for why null
   * and `{status: 'NONE'}` must render differently.
   */
  conflict: ConflictInfo.nullable(),
});
export type InvitationView = z.infer<typeof InvitationView>;

export const InvitationListResult = z.object({
  items: z.array(InvitationView),
  nextCursor: z.string().nullable(),
});
export type InvitationListResult = z.infer<typeof InvitationListResult>;

// Producer-side: the invitations this producer has sent one talent, so the
// invite sheet can mark roles "Invited" after an app restart. One invitation
// ever per (role, talent), so per talent this is bounded by the producer's
// role count; the cap only guards against a pathological account.
export const SENT_INVITATIONS_MAX = 200;

export const ListSentInvitationsQuery = z.object({
  talentId: z.string().trim().min(1),
  roleId: z.string().trim().min(1).optional(),
});
export type ListSentInvitationsQuery = z.infer<typeof ListSentInvitationsQuery>;

export const SentInvitationItem = z.object({
  id: z.string(),
  roleId: z.string(),
  talentId: z.string(),
  status: z.enum(InvitationStatusValues),
  createdAt: z.string().datetime(),
});
export type SentInvitationItem = z.infer<typeof SentInvitationItem>;

export const SentInvitationListResult = z.object({
  items: z.array(SentInvitationItem),
});
export type SentInvitationListResult = z.infer<typeof SentInvitationListResult>;
