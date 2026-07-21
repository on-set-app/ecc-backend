import { Injectable } from '@nestjs/common';
import type { Prisma, TapeRequest } from '@prisma/client';

import { PrismaService } from '../../infra/prisma/prisma.service';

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
        where: { deletedAt: null, isPrimary: true, kind: 'IMAGE' as const },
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
      project: { title: string; producerId: string };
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
            project: { select: { title: true, producerId: true } },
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
          select: { project: { select: { producer: { select: { userId: true } } } } },
        },
      },
    });
  }

  /** The one-open-request-per-application guard. */
  findRequestedByApplication(applicationId: string): Promise<TapeRequest | null> {
    return this.prisma.tapeRequest.findFirst({
      where: { applicationId, status: 'REQUESTED' },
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
  }): Promise<TapeRequestWithEmbeds> {
    return this.prisma.tapeRequest.create({
      data,
      include: TAPE_REQUEST_EMBEDS,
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

  /** Talent-side inbox: open (REQUESTED) requests, newest first, cursor + 1 row. */
  listRequestedForTalent(
    filter: ListForTalentFilter,
  ): Promise<TapeRequestWithEmbeds[]> {
    return this.prisma.tapeRequest.findMany({
      where: { talentId: filter.talentId, status: 'REQUESTED' },
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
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
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: TAPE_REQUEST_EMBEDS,
    });
  }
}
