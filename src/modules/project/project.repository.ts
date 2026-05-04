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
}
