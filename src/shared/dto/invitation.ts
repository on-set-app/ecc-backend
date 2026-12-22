import { z } from "zod";
import {
  InvitationStatusValues,
  PayStatusValues,
  TalentCategoryValues,
} from "../enums";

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
   * @deprecated Calendar removed in round 4 set 2; always no-conflict; field
   * removed next release. Always null — see dto/conflict.ts.
   */
  conflict: z.null(),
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

// =============================================================================
// Invite to apply (round 4 simplification): one call for the invite sheet.
// docs/round-4/simplification/01-invite-status.md is the contract.
// =============================================================================

/**
 * `params.reason` on POST /v1/invitations' 403 INVITATION_NOT_ALLOWED:
 *   ROLE_NOT_OPEN    the role is not open (a talent could not apply to it)
 *   ALREADY_APPLIED  the talent has an application to the role (any status)
 *   ALREADY_INVITED  the pair already has an invitation (any status)
 *   AGE_GROUP_MISMATCH (UX phase B7, switch on) a minor to a role not for
 *                    guardian-managed minors, or an adult to one that is
 */
export const InvitationRefusalReasonValues = [
  "ROLE_NOT_OPEN",
  "ALREADY_APPLIED",
  "ALREADY_INVITED",
  // UX phase B7
  "AGE_GROUP_MISMATCH",
] as const;
export type InvitationRefusalReason =
  (typeof InvitationRefusalReasonValues)[number];

/** Most roles GET /v1/invitations/roles lists (newest projects first). */
export const INVITE_ROLES_MAX = 200;

export const ListInviteRolesQuery = z.object({
  talentId: z.string().trim().min(1),
});
export type ListInviteRolesQuery = z.infer<typeof ListInviteRolesQuery>;

/**
 * The talent's relation to one role: APPLIED (an application in any
 * status; applicationId set), else INVITED (an invitation in any status;
 * invitedAt set), else NONE.
 */
export const InviteRoleRelationValues = ["APPLIED", "INVITED", "NONE"] as const;
export type InviteRoleRelation = (typeof InviteRoleRelationValues)[number];

export const InviteRoleItem = z.object({
  roleId: z.string(),
  roleTitle: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  category: z.enum(TalentCategoryValues),
  relation: z.enum(InviteRoleRelationValues),
  applicationId: z.string().nullable(),
  invitedAt: z.string().datetime().nullable(),
});
export type InviteRoleItem = z.infer<typeof InviteRoleItem>;

export const InviteRolesResult = z.object({
  talentId: z.string(),
  /**
   * Whether POST /v1/invitations would accept this talent at all (PUBLIC,
   * has not blocked the caller, not deleted, a minor only with approved
   * guardian consent). False for a non-PUBLIC applicant the caller may
   * still view: hide "Invite" on NONE roles.
   */
  canInvite: z.boolean(),
  items: z.array(InviteRoleItem),
});
export type InviteRolesResult = z.infer<typeof InviteRolesResult>;
