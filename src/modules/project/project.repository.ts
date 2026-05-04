import { Injectable } from '@nestjs/common';
import type { Prisma, Project } from '@prisma/client';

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
    filter: { status?: Prisma.ProjectWhereInput['status'] } = {},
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

  /** Admin moderation queue. Mirrors verification.repository.list signature. */
  listForAdmin(
    filter: { status?: Prisma.ProjectWhereInput['status'] } = {},
  ): Promise<ProjectWithRoles[]> {
    return this.prisma.project.findMany({
      where: {
        deletedAt: null,
        ...(filter.status ? { status: filter.status } : {}),
      },
      orderBy: { createdAt: 'desc' },
      include: { roles: { orderBy: { createdAt: 'asc' } } },
    });
  }

  create(data: Prisma.ProjectCreateInput): Promise<Project> {
    return this.prisma.project.create({ data });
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
