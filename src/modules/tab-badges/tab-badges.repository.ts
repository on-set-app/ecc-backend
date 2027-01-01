import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import { ApplicationStatuses } from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";
import { talentHasNotBlocked } from "../booking/booking-closed";
import { pendingInvitationsWhere } from "../hub/hub.repository";

// =============================================================================
// TabBadgesRepository — the Roles, Today and Projects numbers (Update 5).
// -----------------------------------------------------------------------------
// The Messages number is MessagingService's (the inbox's own unread rule);
// the rest are here. Each is one indexed read:
//   roles     Invitation(talentId, status, createdAt)
//   today     Booking(talentId, status, issuedAt)
//   projects  Application(roleId, producerSeenAt), through the caller's
//             published projects' roles
// No new index: each count starts from an existing composite.
// =============================================================================

/** The talent fields the counts read. */
export interface BadgeTalent {
  readonly id: string;
  readonly invitationsSeenAt: Date | null;
  readonly blockedProducers: readonly string[];
}

/** The producer fields the counts read. */
export interface BadgeProducer {
  readonly id: string;
  readonly applicantsSeenAt: Date | null;
}

@Injectable()
export class TabBadgesRepository {
  constructor(private readonly prisma: PrismaService) {}

  findTalent(userId: string): Promise<BadgeTalent | null> {
    return this.prisma.talentProfile.findUnique({
      where: { userId },
      select: { id: true, invitationsSeenAt: true, blockedProducers: true },
    });
  }

  findProducer(userId: string): Promise<BadgeProducer | null> {
    return this.prisma.producerProfile.findUnique({
      where: { userId },
      select: { id: true, applicantsSeenAt: true },
    });
  }

  /** The project a role belongs to, or null for an unknown role. */
  async findRoleProjectId(roleId: string): Promise<string | null> {
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      select: { projectId: true },
    });
    return role?.projectId ?? null;
  }

  async markInvitationsSeen(talentId: string, at: Date): Promise<void> {
    await this.prisma.talentProfile.update({
      where: { id: talentId },
      data: { invitationsSeenAt: at },
    });
  }

  async markApplicantsSeen(producerId: string, at: Date): Promise<void> {
    await this.prisma.producerProfile.update({
      where: { id: producerId },
      data: { applicantsSeenAt: at },
    });
  }

  /**
   * Roles: the invitations the Today screen's "N invitations to apply"
   * counts (HubRepository's rule: PENDING, role not closed, project not
   * deleted) created after the talent last opened the invitations list.
   * Applying or declining answers one; a block declines the pair's; the
   * role closing (by the producer, the deadline sweep or the project
   * closing) takes it off.
   */
  countRoles(talent: BadgeTalent): Promise<number> {
    return this.prisma.invitation.count({
      where: {
        ...pendingInvitationsWhere(talent.id),
        ...(talent.invitationsSeenAt
          ? { createdAt: { gt: talent.invitationsSeenAt } }
          : {}),
      },
    });
  }

  /**
   * Today: offers waiting for the talent's answer. An offer has no expiry
   * (its reply-by day is informational; accept still works after it), so
   * every ISSUED offer counts until it is answered or cancelled. While the
   * talent has blocked the producer the offer is closed to every action
   * (booking-closed.ts), so it does not count. Nor does an offer on hold
   * for a deleted account (heldAt).
   */
  countToday(talent: BadgeTalent): Promise<number> {
    return this.prisma.booking.count({
      where: {
        talentId: talent.id,
        status: "ISSUED",
        // Update 5 account deletion: an offer on hold (either party
        // deleted their account less than 7 days ago) is closed to every
        // action, so it does not count; a restore brings it back.
        heldAt: null,
        ...(talent.blockedProducers.length > 0
          ? { producerId: { notIn: [...talent.blockedProducers] } }
          : {}),
      },
    });
  }

  /**
   * Projects: the project cards' "N new" on the caller's published projects
   * — SUBMITTED applications nobody on the project has opened
   * (producerSeenAt NULL) — minus those that arrived before the caller last
   * cleared the tab (applicantsSeenAt). Own projects, plus those the caller
   * may see applicants on as a team member; as on the applicant list, a
   * member never counts a talent who blocked their own producer profile.
   * The role may be closed to new applications: its applicants still wait
   * for a decision, so they count while the project is published.
   */
  countProjects(
    producer: BadgeProducer,
    memberProjectIds: readonly string[],
  ): Promise<number> {
    const live = { status: "PUBLISHED", deletedAt: null } as const;
    const scopes: Prisma.ApplicationWhereInput[] = [
      { role: { project: { producerId: producer.id, ...live } } },
    ];
    if (memberProjectIds.length > 0) {
      scopes.push({
        role: { project: { id: { in: [...memberProjectIds] }, ...live } },
        talent: talentHasNotBlocked(producer.id),
      });
    }
    return this.prisma.application.count({
      where: {
        status: ApplicationStatuses.SUBMITTED,
        producerSeenAt: null,
        // Update 5 account deletion: an application on hold (its talent
        // deleted their account less than 7 days ago) is off the applicant
        // list, so it does not count; a restore brings it back.
        heldAt: null,
        ...(producer.applicantsSeenAt
          ? { createdAt: { gt: producer.applicantsSeenAt } }
          : {}),
        OR: scopes,
      },
    });
  }
}
