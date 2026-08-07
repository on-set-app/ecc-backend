import { Injectable } from '@nestjs/common';
import type { Prisma, ProjectStatus } from '@prisma/client';

import { PrismaService } from '../../infra/prisma/prisma.service';

import type { ProjectWithRoles } from './project.mapper';

@Injectable()
export class ProjectRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Always include roles + filter soft-deleted out — every consumer needs both. */
  findById(id: string): Promise<ProjectWithRoles | null> {
    return this.prisma.project.findFirst({
      where: { id, deletedAt: null },
      include: { roles: { orderBy: { createdAt: 'asc' } } },
    });
  }

  /** Producer dashboard list. Newest first; optional status filter. */
  listForProducer(
    producerId: string,
    filter: { status?: ProjectStatus } = {},
  ): Promise<ProjectWithRoles[]> {
    return this.prisma.project.findMany({
      where: {
        producerId,
        deletedAt: null,
        ...(filter.status ? { status: filter.status } : {}),
      },
      orderBy: { createdAt: 'desc' },
      include: { roles: { orderBy: { createdAt: 'asc' } } },
    });
  }

  /**
   * Admin moderation queue. Mirrors verification.repository.list signature.
   * Status is constrained to a single ProjectStatus enum value (not the full
   * Prisma filter dialect) so admin callers can't smuggle `notIn`/`in`
   * filters that the API never advertises.
   */
  listForAdmin(filter: { status?: ProjectStatus } = {}): Promise<ProjectWithRoles[]> {
    return this.prisma.project.findMany({
      where: {
        deletedAt: null,
        ...(filter.status ? { status: filter.status } : {}),
      },
      orderBy: { createdAt: 'desc' },
      include: { roles: { orderBy: { createdAt: 'asc' } } },
    });
  }

  /**
   * Create returns the eagerly-loaded ProjectWithRoles shape — keeps the
   * mapper free of `as ProjectWithRoles` casts and matches what every other
   * read returns. roles[] is empty by definition (cuid-generated id; nothing
   * could have been attached yet).
   */
  create(data: Prisma.ProjectCreateInput): Promise<ProjectWithRoles> {
    return this.prisma.project.create({
      data,
      include: { roles: { orderBy: { createdAt: 'asc' } } },
    });
  }

  update(id: string, data: Prisma.ProjectUpdateInput): Promise<ProjectWithRoles> {
    return this.prisma.project.update({
      // Soft-delete guard: never resurrect a deleted project. If the project
      // was deleted between findById and update, Prisma throws P2025 which
      // the global filter maps to 404.
      where: { id, deletedAt: null },
      data,
      include: { roles: { orderBy: { createdAt: 'asc' } } },
    });
  }

  // ===========================================================================
  // Apply deadlines (ON-SET Phase 7)
  // ===========================================================================

  /**
   * Close every still-open role whose project's apply deadline has passed.
   *
   * `autoClosedAt` is stamped alongside `closedAt` and is the ONLY thing
   * that marks a closure as reversible — a role a producer closes by hand
   * (Phase 9) gets `closedAt` with this left NULL, so reopen can never
   * resurrect it.
   *
   * `closedAt: null` in the predicate is what makes the sweep idempotent:
   * a second run in the same hour matches nothing.
   *
   * Bounded by `limit`. An unbounded UPDATE would hold row locks across an
   * arbitrarily large set — the same reason the tape and verification
   * sweeps are batched.
   */
  async closeRolesPastDeadline(now: Date, limit: number): Promise<number> {
    const due = await this.prisma.role.findMany({
      where: {
        closedAt: null,
        project: {
          deletedAt: null,
          status: 'PUBLISHED',
          applyDeadline: { not: null, lt: now },
        },
      },
      select: { id: true },
      take: limit,
    });
    if (due.length === 0) return 0;
    const result = await this.prisma.role.updateMany({
      // Re-assert closedAt: null so a concurrent close between the read and
      // the write wins rather than being overwritten with a later timestamp.
      where: { id: { in: due.map((r) => r.id) }, closedAt: null },
      data: { closedAt: now, autoClosedAt: now },
    });
    return result.count;
  }

  /**
   * Move the deadline forward and bring back the roles the sweep closed —
   * one transaction, because a producer seeing "reopened" while the roles
   * stayed shut (or the reverse) is worse than either failure alone.
   *
   * Returns the number of roles actually reopened so the caller can reject
   * a no-op rather than reporting success for nothing.
   */
  async reopenAutoClosedRoles(
    projectId: string,
    applyDeadline: Date,
  ): Promise<{ reopened: number; project: ProjectWithRoles }> {
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.role.updateMany({
        where: { projectId, autoClosedAt: { not: null } },
        data: { closedAt: null, autoClosedAt: null },
      });
      const project = await tx.project.update({
        where: { id: projectId, deletedAt: null },
        data: { applyDeadline },
        include: { roles: { orderBy: { createdAt: 'asc' } } },
      });
      return { reopened: result.count, project };
    });
  }
}
