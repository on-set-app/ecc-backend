import type { Invitation } from '@prisma/client';

import {
  normalizeTalentCategories,
  type ConflictInfo,
  type InvitationStatus,
  type InvitationView,
  type PayStatus,
} from '@shared';

import type { InvitationWithEmbeds } from './invitation.repository';

export function toInvitationView(
  inv: InvitationWithEmbeds | Invitation,
  conflict: ConflictInfo | null = null,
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
            normalizeTalentCategories([embeds.role.category])[0] ?? 'ACTOR',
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
    // ON-SET Phase 8 — null means NOT COMPUTED. Only the talent-side list
    // passes a real check; a producer reading their own sent invitations has
    // no calendar for this to be about.
    conflict,
  };
}
