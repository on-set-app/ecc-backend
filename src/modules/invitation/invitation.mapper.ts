import type { Invitation } from '@prisma/client';

import type {
  InvitationStatus,
  InvitationView,
  PayStatus,
  TalentCategory,
} from '@shared';

import type { InvitationWithEmbeds } from './invitation.repository';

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
          category: embeds.role.category as TalentCategory,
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
  };
}
