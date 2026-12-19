import type { Invitation } from "@prisma/client";

import {
  normalizeTalentCategories,
  type InvitationStatus,
  type InvitationView,
  type InviteRoleItem,
  type PayStatus,
  type SentInvitationItem,
} from "@shared";

import type {
  InvitationWithEmbeds,
  RoleForInvite,
} from "./invitation.repository";

export function toInvitationView(
  inv: InvitationWithEmbeds | Invitation,
): InvitationView {
  const embeds = inv as Partial<InvitationWithEmbeds>;
  return {
    id: inv.id,
    roleId: inv.roleId,
    talentId: inv.talentId,
    producerId: inv.producerId,
    status: inv.status as InvitationStatus,
    note: inv.note ?? null,
    createdAt: inv.createdAt.toISOString(),
    respondedAt: inv.respondedAt?.toISOString() ?? null,
    role: embeds.role
      ? {
          id: embeds.role.id,
          title: embeds.role.title,
          projectId: embeds.role.projectId,
          projectTitle: embeds.role.project.title,
          // Defensive canonical mapping (legacy PG values → ON-SET six).
          category:
            normalizeTalentCategories([embeds.role.category])[0] ?? "ACTOR",
          payStatus: embeds.role.payStatus as PayStatus,
          payAmountEgp: embeds.role.payAmountEgp ?? null,
        }
      : null,
    producer: embeds.producer
      ? {
          id: embeds.producer.id,
          companyName: embeds.producer.companyName,
          verified: embeds.producer.verified,
        }
      : null,
    // Deprecated (round 4 set 2): the Calendar is gone, nothing is checked.
    conflict: null,
  };
}

/** Slim producer-side row: enough to mark a role "Invited". */
export function toSentInvitationItem(inv: Invitation): SentInvitationItem {
  return {
    id: inv.id,
    roleId: inv.roleId,
    talentId: inv.talentId,
    status: inv.status as InvitationStatus,
    createdAt: inv.createdAt.toISOString(),
  };
}

/**
 * One invite-sheet row. APPLIED wins over INVITED (an application, in any
 * status, makes an invite meaningless); each carries only its own field.
 */
export function toInviteRoleItem(
  role: RoleForInvite,
  applicationId: string | null,
  invitedAt: Date | null,
): InviteRoleItem {
  const base = {
    roleId: role.id,
    roleTitle: role.title,
    projectId: role.projectId,
    projectTitle: role.project.title,
    // Defensive canonical mapping (legacy PG values → ON-SET six).
    category: normalizeTalentCategories([role.category])[0] ?? "ACTOR",
  };
  if (applicationId !== null) {
    return { ...base, relation: "APPLIED", applicationId, invitedAt: null };
  }
  if (invitedAt !== null) {
    return {
      ...base,
      relation: "INVITED",
      applicationId: null,
      invitedAt: invitedAt.toISOString(),
    };
  }
  return { ...base, relation: "NONE", applicationId: null, invitedAt: null };
}
