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
        // ON-SET Phase 8: the project window the conflict check compares
        // against. Selected here rather than re-fetched per card — the
        // invitation list is exactly where an N+1 would land.
        project: {
          select: {
            id: true;
            title: true;
            shootStart: true;
            shootEnd: true;
            shootMode: true;
            shootDays: true;
          };
        };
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
      project: {
        select: {
          id: true,
          title: true,
          shootStart: true,
          shootEnd: true,
          shootMode: true,
          shootDays: true,
        },
      },
    },
  },
  producer: { select: { id: true, companyName: true, verified: true } },
} satisfies Prisma.InvitationInclude;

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

  /** Minimal role+project shape for the invite authorization checks. */
  findRoleForInvite(roleId: string): Promise<{
    id: string;
    title: string;
    closedAt: Date | null;
    project: { status: string; producerId: string; title: string };
  } | null> {
    return this.prisma.role.findUnique({
      where: { id: roleId },
      select: {
        id: true,
        title: true,
        closedAt: true,
        project: { select: { status: true, producerId: true, title: true } },
      },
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
    producerId: string;
    talentId: string;
    roleId?: string;
    limit: number;
  }): Promise<Invitation[]> {
    return this.prisma.invitation.findMany({
      where: {
        producerId: filter.producerId,
        talentId: filter.talentId,
        ...(filter.roleId ? { roleId: filter.roleId } : {}),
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
