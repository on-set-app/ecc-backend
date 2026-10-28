import { Injectable } from "@nestjs/common";

import { HUB_INVITATION_LIMIT, type ShootMode } from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";

// =============================================================================
// Hub persistence — ON-SET Phase 8.
// -----------------------------------------------------------------------------
// The hub reads across five aggregates (bookings, saved roles, applications,
// tape requests, invitations) to paint one screen. It talks to Prisma
// directly rather than importing five modules: each read is a single scoped
// query, and routing them through five services would mean five modules'
// worth of pagination, mapping and permission logic for data that is only
// ever counted or shown as one card.
//
// Every method here is one query. The service issues them together — see the
// Promise.all in HubService.load.
// =============================================================================

export type HubShootRow = {
  id: string;
  role: {
    id: string;
    title: string;
    project: {
      id: string;
      title: string;
      city: string;
      governorate: string;
      addressLine: string | null;
      lat: number | null;
      lng: number | null;
      shootStart: Date | null;
      shootEnd: Date | null;
      shootMode: ShootMode;
      shootDays: string[];
      producer: { companyName: string };
    };
  };
};

export type HubDeadlineRow = {
  role: {
    id: string;
    title: string;
    project: { title: string; applyDeadline: Date | null };
  };
};

export type HubInvitationRow = {
  id: string;
  createdAt: Date;
  role: {
    id: string;
    title: string;
    project: {
      id: string;
      title: string;
      shootStart: Date | null;
      shootEnd: Date | null;
      shootMode: ShootMode;
      shootDays: string[];
    };
  };
  producer: { companyName: string };
};

@Injectable()
export class HubRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The next confirmed shoot.
   *
   * Ordered by the project's shoot start, which is why Project(shootStart)
   * exists. `gte: now` rather than `gt` so a shoot starting today — the one
   * the talent most needs on their home screen — is still "next" rather than
   * already past.
   */
  findNextShoot(talentId: string, now: Date): Promise<HubShootRow | null> {
    return this.prisma.booking.findFirst({
      where: {
        talentId,
        status: "ACCEPTED",
        role: { project: { deletedAt: null, shootStart: { gte: now } } },
      },
      orderBy: { role: { project: { shootStart: "asc" } } },
      select: {
        id: true,
        role: {
          select: {
            id: true,
            title: true,
            project: {
              select: {
                id: true,
                title: true,
                city: true,
                governorate: true,
                addressLine: true,
                // Revealed on the same grounds as addressLine: this row is
                // an ACCEPTED booking by construction.
                lat: true,
                lng: true,
                shootStart: true,
                shootEnd: true,
                shootMode: true,
                shootDays: true,
                producer: { select: { companyName: true } },
              },
            },
          },
        },
      },
    });
  }

  /**
   * The saved call closing soonest.
   *
   * Only roles that are still open: reminding someone about a call that
   * already closed sends them to a dead end and teaches them to ignore the
   * next one. Same rule the Phase 7 deadline sweep applies.
   */
  findNextDeadline(
    talentId: string,
    now: Date,
  ): Promise<HubDeadlineRow | null> {
    return this.prisma.savedRole.findFirst({
      where: {
        talentId,
        role: {
          closedAt: null,
          project: {
            deletedAt: null,
            status: "PUBLISHED",
            applyDeadline: { gt: now },
          },
        },
      },
      orderBy: { role: { project: { applyDeadline: "asc" } } },
      select: {
        role: {
          select: {
            id: true,
            title: true,
            project: { select: { title: true, applyDeadline: true } },
          },
        },
      },
    });
  }

  /**
   * Pending invitations, newest first, capped.
   *
   * The hub is a summary — past the cap the counter tile is the truth and the
   * user taps through. Closed roles are excluded because an invitation to a
   * role nobody can apply to any more is not an action.
   */
  listPendingInvitations(talentId: string): Promise<HubInvitationRow[]> {
    return this.prisma.invitation.findMany({
      where: {
        talentId,
        status: "PENDING",
        role: { closedAt: null, project: { deletedAt: null } },
      },
      orderBy: { createdAt: "desc" },
      take: HUB_INVITATION_LIMIT,
      select: {
        id: true,
        createdAt: true,
        role: {
          select: {
            id: true,
            title: true,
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
        producer: { select: { companyName: true } },
      },
    });
  }

  /**
   * Applications still awaiting a decision.
   *
   * SUBMITTED and SHORTLISTED both count: from the talent's side a shortlist
   * is not an outcome, it is a longer wait. REJECTED, BOOKED and WITHDRAWN
   * are all decided.
   */
  countPendingApplications(talentId: string): Promise<number> {
    return this.prisma.application.count({
      where: { talentId, status: { in: ["SUBMITTED", "SHORTLISTED"] } },
    });
  }

  /** Saved drafts. Same predicate as the Phase 7 drafts list. */
  countSavedDrafts(talentId: string): Promise<number> {
    return this.prisma.savedRole.count({
      where: { talentId, role: { project: { deletedAt: null } } },
    });
  }

  /** Self-tapes the talent has been asked for and not yet answered. */
  countTapesRequested(talentId: string): Promise<number> {
    return this.prisma.tapeRequest.count({
      where: { talentId, status: "REQUESTED" },
    });
  }

  /** Bookings completed since `since` — the caller supplies the month start. */
  countCompletedSince(talentId: string, since: Date): Promise<number> {
    return this.prisma.booking.count({
      where: { talentId, status: "COMPLETED", completedAt: { gte: since } },
    });
  }
}
