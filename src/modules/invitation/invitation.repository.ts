import { Injectable } from "@nestjs/common";
import type { Invitation, Prisma } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

// =============================================================================
// InvitationRepository — data access for invite-to-apply.
// =============================================================================

export type InvitationWithEmbeds = Prisma.InvitationGetPayload<{
  include: {
    role: {
      select: {
        id: true;
        title: true;
        projectId: true;
        category: true;
        payStatus: true;
        payAmountEgp: true;
        project: { select: { title: true } };
      };
    };
    producer: { select: { id: true; companyName: true; verified: true } };
  };
}>;

const INVITATION_EMBEDS = {
  role: {
    select: {
      id: true,
      title: true,
      projectId: true,
      category: true,
      payStatus: true,
      payAmountEgp: true,
      project: { select: { title: true } },
    },
  },
  producer: { select: { id: true, companyName: true, verified: true } },
} satisfies Prisma.InvitationInclude;

// The open-role fields (RoleOpenFields in application/role-open.ts; the
// service passes rows to roleNotOpenReason, so a missing field fails to
// compile) plus what the invite needs: ownership, titles, category.
const ROLE_FOR_INVITE_SELECT = {
  id: true,
  title: true,
  category: true,
  projectId: true,
  closedAt: true,
  ageMin: true,
  ageMax: true,
  // UX phase B7: roles for guardian-managed minors.
  ageGroup: true,
  project: {
    select: {
      title: true,
      producerId: true,
      status: true,
      shootEnd: true,
      applyDeadline: true,
      deletedAt: true,
      hiddenAt: true,
      producer: {
        select: {
          deletedAt: true,
          hiddenAt: true,
          user: { select: { deletedAt: true, suspendedAt: true } },
          // UX phase B6: a team member's invite is sent in the project's name.
          companyName: true,
          // UX phase B3a + B6: the talent must be listed for the project's
          // producer too when a team member invites (invitableBy).
          entityType: true,
          verified: true,
          verifiedAt: true,
          verificationExpiresAt: true,
          verifiedEntityType: true,
        },
      },
    },
  },
} satisfies Prisma.RoleSelect;

export type RoleForInvite = Prisma.RoleGetPayload<{
  select: typeof ROLE_FOR_INVITE_SELECT;
}>;

export interface ListForTalentFilter {
  readonly talentId: string;
  readonly cursorId?: string;
  readonly limit: number;
}

@Injectable()
export class InvitationRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByRoleAndTalent(
    roleId: string,
    talentId: string,
  ): Promise<Invitation | null> {
    return this.prisma.invitation.findUnique({
      where: { roleId_talentId: { roleId, talentId } },
    });
  }

  /** Role + project shape for the invite ownership and open-role checks. */
  findRoleForInvite(roleId: string): Promise<RoleForInvite | null> {
    return this.prisma.role.findUnique({
      where: { id: roleId },
      select: ROLE_FOR_INVITE_SELECT,
    });
  }

  /**
   * Invite sheet: the roles that might be open (PUBLISHED, not deleted or
   * hidden, role not closed) of the projects in `projects` (the producer's
   * own and, UX phase B6, those they may invite to as a team member), newest
   * project first, then role creation order. The caller applies
   * roleNotOpenReason to the rest.
   */
  listOpenRoleCandidates(
    projects: Prisma.ProjectWhereInput,
    limit: number,
  ): Promise<RoleForInvite[]> {
    return this.prisma.role.findMany({
      where: {
        closedAt: null,
        project: {
          AND: [
            projects,
            { status: "PUBLISHED", deletedAt: null, hiddenAt: null },
          ],
        },
      },
      orderBy: [
        { project: { createdAt: "desc" } },
        { projectId: "desc" },
        { createdAt: "asc" },
        { id: "asc" },
      ],
      take: limit,
      select: ROLE_FOR_INVITE_SELECT,
    });
  }

  /** The talent's applications (any status) to any of these roles. */
  findApplicationsForTalent(
    talentId: string,
    roleIds: readonly string[],
  ): Promise<{ id: string; roleId: string }[]> {
    return this.prisma.application.findMany({
      where: { talentId, roleId: { in: [...roleIds] } },
      select: { id: true, roleId: true },
    });
  }

  /** The talent's invitations (any status) to any of these roles. */
  findInvitationsForTalent(
    talentId: string,
    roleIds: readonly string[],
  ): Promise<{ roleId: string; createdAt: Date }[]> {
    return this.prisma.invitation.findMany({
      where: { talentId, roleId: { in: [...roleIds] } },
      select: { roleId: true, createdAt: true },
    });
  }

  findById(id: string): Promise<InvitationWithEmbeds | null> {
    return this.prisma.invitation.findUnique({
      where: { id },
      include: INVITATION_EMBEDS,
    });
  }

  create(data: {
    roleId: string;
    talentId: string;
    producerId: string;
    note: string | null;
  }): Promise<InvitationWithEmbeds> {
    return this.prisma.invitation.create({
      data,
      include: INVITATION_EMBEDS,
    });
  }

  /** Talent-side inbox: PENDING invites, newest first, cursor + 1 row. */
  listPendingForTalent(
    filter: ListForTalentFilter,
  ): Promise<InvitationWithEmbeds[]> {
    return this.prisma.invitation.findMany({
      where: { talentId: filter.talentId, status: "PENDING" },
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: INVITATION_EMBEDS,
    });
  }

  /** Producer-side: what this producer sent one talent, newest first. */
  listSentByProducer(filter: {
    // The producer's own invitations or (UX phase B6) those and the ones on
    // projects they may invite to as a team member.
    scope: Prisma.InvitationWhereInput;
    talentId: string;
    roleId?: string;
    limit: number;
  }): Promise<Invitation[]> {
    return this.prisma.invitation.findMany({
      where: {
        AND: [
          filter.scope,
          {
            talentId: filter.talentId,
            ...(filter.roleId ? { roleId: filter.roleId } : {}),
          },
        ],
      },
      take: filter.limit,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  }

  decline(id: string): Promise<Invitation> {
    return this.prisma.invitation.update({
      where: { id },
      data: { status: "DECLINED", respondedAt: new Date() },
    });
  }

  /**
   * Idempotent accept-by-pair — called by the application.submitted
   * listener. updateMany so a missing/non-PENDING invitation is a no-op,
   * not an error.
   */
  async markAcceptedByPair(roleId: string, talentId: string): Promise<void> {
    await this.prisma.invitation.updateMany({
      where: { roleId, talentId, status: "PENDING" },
      data: { status: "ACCEPTED", respondedAt: new Date() },
    });
  }
}
