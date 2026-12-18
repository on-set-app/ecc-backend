import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  HUB_INVITATION_LIMIT,
  applyDeadlineCutoff,
  shootEndCutoff,
  type ShootMode,
} from "@shared";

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
      // Nullable in the schema (a draft may lack them); an ACCEPTED booking
      // only exists past submit — HubService narrows with publishedLocation.
      city: string | null;
      governorate: string | null;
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
    project: { id: string; title: string };
  };
  producer: { companyName: string };
};

/** Live bookings scanned for the next shoot — far above any real talent's. */
const HUB_SHOOT_CANDIDATE_LIMIT = 20;

@Injectable()
export class HubRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Candidates for the next confirmed shoot: every ACCEPTED booking whose
   * shoot has not ended — its last day (shootEnd; a one-day shoot's
   * shootStart) is today or later in Cairo. That keeps a shoot already under
   * way and a DAYS project whose first day has passed; the service picks the
   * one whose next shoot day is soonest, which SQL cannot order by for a
   * DAYS list.
   *
   * Ordered by shootStart (indexed) and bounded: a talent holds a handful of
   * live bookings, and for RANGE shoots start order IS next-day order.
   */
  findUpcomingShoots(talentId: string, now: Date): Promise<HubShootRow[]> {
    const todayStart = shootEndCutoff(now);
    return this.prisma.booking.findMany({
      where: {
        talentId,
        status: "ACCEPTED",
        role: {
          project: {
            deletedAt: null,
            OR: [
              { shootEnd: { gte: todayStart } },
              { shootEnd: null, shootStart: { gte: todayStart } },
            ],
          },
        },
      },
      orderBy: { role: { project: { shootStart: "asc" } } },
      take: HUB_SHOOT_CANDIDATE_LIMIT,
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
            // Round 4 (G): open through the whole deadline day in Cairo.
            applyDeadline: { gte: applyDeadlineCutoff(now) },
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
      where: pendingInvitationsWhere(talentId),
      orderBy: { createdAt: "desc" },
      take: HUB_INVITATION_LIMIT,
      select: {
        id: true,
        createdAt: true,
        role: {
          select: {
            id: true,
            title: true,
            project: { select: { id: true, title: true } },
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
  /**
   * All pending invitations the list above draws from, uncapped: the
   * "N invitations to apply" count. Same filter as the list.
   */
  countPendingInvitations(talentId: string): Promise<number> {
    return this.prisma.invitation.count({
      where: pendingInvitationsWhere(talentId),
    });
  }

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

/**
 * A talent's pending invitations that are still actionable: PENDING, on a
 * role that is not closed, in a project that is not deleted. Shared by the
 * capped list and its count so the two never disagree.
 */
function pendingInvitationsWhere(
  talentId: string,
): Prisma.InvitationWhereInput {
  return {
    talentId,
    status: "PENDING",
    role: { closedAt: null, project: { deletedAt: null } },
  };
}
