import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type TapeRequest,
  type TapeRequestStatus,
} from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

// =============================================================================
// TapeRequestRepository — data access for self-tape requests.
// =============================================================================

export type TapeRequestWithEmbeds = Prisma.TapeRequestGetPayload<{
  include: typeof TAPE_REQUEST_EMBEDS;
}>;

// Role/project context rides in via the application relation; talent's
// preview only ever needs the primary headshot, so the media include is
// narrowed to that single row (same pattern as APPLICATION_EMBEDS).
const TAPE_REQUEST_EMBEDS = {
  application: {
    select: {
      role: {
        select: {
          id: true,
          title: true,
          projectId: true,
          project: { select: { title: true } },
        },
      },
    },
  },
  producer: {
    select: { id: true, companyName: true, verified: true, userId: true },
  },
  talent: {
    select: {
      id: true,
      displayName: true,
      userId: true,
      mediaAssets: {
        where: { deletedAt: null, isPrimary: true, kind: "IMAGE" as const },
        take: 1,
        select: { url: true, thumbUrl: true },
      },
    },
  },
} satisfies Prisma.TapeRequestInclude;

export interface ListForTalentFilter {
  readonly talentId: string;
  readonly cursorId?: string;
  readonly limit: number;
  /** Omitted = the open inbox (REQUESTED), the Sprint 11 default. */
  readonly status?: TapeRequestStatus;
}

export type SlateTalentRow = Prisma.TalentProfileGetPayload<{
  select: {
    displayName: true;
    dob: true;
    city: true;
    heightCm: true;
    hideAge: true;
    isMinor: true;
    locationPrecision: true;
    completeness: true;
    guardianConsentStatus: true;
    idVerifiedAt: true;
  };
}>;

export interface ExpirableTapeRow {
  readonly id: string;
  readonly videoKey: string | null;
  readonly thumbKey: string | null;
}

@Injectable()
export class TapeRequestRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Minimal application shape for the create authorization checks:
   * producer ownership (role.project.producerId), state gate (status)
   * and event context (titles + talent user).
   */
  findApplicationForTape(applicationId: string): Promise<{
    id: string;
    status: string;
    talentId: string;
    role: {
      id: string;
      title: string;
      project: {
        title: string;
        producerId: string;
        status: string;
        deletedAt: Date | null;
      };
    };
    talent: { userId: string; displayName: string };
  } | null> {
    return this.prisma.application.findUnique({
      where: { id: applicationId },
      select: {
        id: true,
        status: true,
        talentId: true,
        role: {
          select: {
            id: true,
            title: true,
            project: {
              select: {
                title: true,
                producerId: true,
                status: true,
                deletedAt: true,
              },
            },
          },
        },
        talent: { select: { userId: true, displayName: true } },
      },
    });
  }

  /**
   * Participant shape for the application-scoped list — both sides'
   * userIds so the service can 404 anyone else.
   */
  findApplicationParticipants(applicationId: string): Promise<{
    id: string;
    talent: { userId: string };
    role: { project: { producer: { userId: string } } };
  } | null> {
    return this.prisma.application.findUnique({
      where: { id: applicationId },
      select: {
        id: true,
        talent: { select: { userId: true } },
        role: {
          select: {
            project: { select: { producer: { select: { userId: true } } } },
          },
        },
      },
    });
  }

  /** The one-open-request-per-application guard. */
  findRequestedByApplication(
    applicationId: string,
  ): Promise<TapeRequest | null> {
    return this.prisma.tapeRequest.findFirst({
      where: { applicationId, status: "REQUESTED" },
    });
  }

  findById(id: string): Promise<TapeRequestWithEmbeds | null> {
    return this.prisma.tapeRequest.findUnique({
      where: { id },
      include: TAPE_REQUEST_EMBEDS,
    });
  }

  create(data: {
    applicationId: string;
    talentId: string;
    producerId: string;
    instructions: string;
    sides: string | null;
    dueAt: Date | null;
    tapeLimitSec: number | null;
  }): Promise<TapeRequestWithEmbeds> {
    return this.prisma.tapeRequest.create({
      data,
      include: TAPE_REQUEST_EMBEDS,
    });
  }

  /**
   * Talent fields the auto-slate needs. Deliberately its own read rather
   * than a widening of TAPE_REQUEST_EMBEDS: the slate is built once, at
   * submit, and every list path would otherwise pay for these columns.
   */
  findTalentForSlate(talentId: string): Promise<SlateTalentRow | null> {
    return this.prisma.talentProfile.findUnique({
      where: { id: talentId },
      select: {
        displayName: true,
        dob: true,
        city: true,
        heightCm: true,
        hideAge: true,
        isMinor: true,
        locationPrecision: true,
        completeness: true,
        guardianConsentStatus: true,
        // ON-SET Phase 6 — fills slot 4 of the ladder printed on the slate.
        idVerifiedAt: true,
      },
    });
  }

  /**
   * Completed bookings — the platform-vouched credit count on the slate.
   * NOT ExternalCredit rows: those are self-declared and ship with a "not
   * verified by ON-SET" disclaimer, so counting them on a slate would
   * launder them into something the platform appears to stand behind.
   */
  countCompletedBookings(talentId: string): Promise<number> {
    return this.prisma.booking.count({
      where: { talentId, status: "COMPLETED" },
    });
  }

  /**
   * Retention sweep candidates: submitted before the cutoff and not yet
   * expired. Bounded per run so one sweep cannot hold a connection open
   * over an unbounded backlog.
   */
  listExpirable(cutoff: Date, limit: number): Promise<ExpirableTapeRow[]> {
    return this.prisma.tapeRequest.findMany({
      where: {
        status: "SUBMITTED",
        submittedAt: { lt: cutoff },
        expiredAt: null,
      },
      take: limit,
      orderBy: { submittedAt: "asc" },
      select: { id: true, videoKey: true, thumbKey: true },
    });
  }

  /** Media is gone; the request row survives so history stays readable. */
  markExpired(id: string, now: Date): Promise<TapeRequest> {
    return this.prisma.tapeRequest.update({
      where: { id },
      data: {
        expiredAt: now,
        videoKey: null,
        thumbKey: null,
      },
    });
  }

  update(
    id: string,
    data: Prisma.TapeRequestUpdateInput,
  ): Promise<TapeRequestWithEmbeds> {
    return this.prisma.tapeRequest.update({
      where: { id },
      data,
      include: TAPE_REQUEST_EMBEDS,
    });
  }

  /**
   * Answer an open request: the write matches only while the row is still
   * REQUESTED, so of a parallel submit/decline/cancel exactly one lands
   * (QA 2026-11-02). Returns null for the losers.
   */
  async updateIfRequested(
    id: string,
    data: Prisma.TapeRequestUpdateInput,
  ): Promise<TapeRequestWithEmbeds | null> {
    try {
      return await this.prisma.tapeRequest.update({
        where: { id, status: "REQUESTED" },
        data,
        include: TAPE_REQUEST_EMBEDS,
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2025"
      ) {
        return null;
      }
      throw err;
    }
  }

  /** Talent-side inbox, newest first, cursor + 1 row. */
  listRequestedForTalent(
    filter: ListForTalentFilter,
  ): Promise<TapeRequestWithEmbeds[]> {
    return this.prisma.tapeRequest.findMany({
      where: {
        talentId: filter.talentId,
        status: filter.status ?? "REQUESTED",
      },
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: TAPE_REQUEST_EMBEDS,
    });
  }

  /**
   * All requests for one application, newest first. Bounded (one open
   * request at a time + short history) so no pagination.
   */
  listByApplication(applicationId: string): Promise<TapeRequestWithEmbeds[]> {
    return this.prisma.tapeRequest.findMany({
      where: { applicationId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: TAPE_REQUEST_EMBEDS,
    });
  }
}
