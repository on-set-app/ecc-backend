import { Injectable } from '@nestjs/common';
import type { Prisma, Project, Role } from '@prisma/client';

import { PrismaService } from '../../infra/prisma/prisma.service';

/**
 * Role lookups always need the parent project — ownership lives on the
 * project, and the state-machine guard reads `project.status` /
 * `project.rolesFrozen`. Returning the joined shape from one query keeps
 * the service layer free of round-trips.
 */
export type RoleWithProject = Role & { project: Project };

@Injectable()
export class RoleRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Look up a role by id, joining its parent project. The
   * `project.deletedAt: null` constraint propagates through the relation
   * filter, so soft-deleted projects' roles are invisible to consumers.
   */
  findByIdWithProject(id: string): Promise<RoleWithProject | null> {
    return this.prisma.role.findFirst({
      where: { id, project: { deletedAt: null } },
      include: { project: true },
    });
  }

  create(data: Prisma.RoleCreateInput): Promise<Role> {
    return this.prisma.role.create({ data });
  }

  /**
   * Update by id only. Soft-delete + ownership + state-machine checks are
   * enforced upstream by the service via findByIdWithProject; this method
   * is the mechanical write.
   *
   * NOTE — Sprint-3 prerequisite. Sprint 2 has no submit/approve surface,
   * so the parent project's status can't change between the service-layer
   * guard (findByIdWithProject) and this write. When Sprint 3 adds those
   * transitions, this method must be hardened against the read-then-write
   * race. The recommended path is to wrap the read+write in a single
   * `prisma.$transaction` and use `updateMany` with a relation-filter where
   * predicate (`project: { status: 'DRAFT', rolesFrozen: false }`), so a
   * concurrent admin approval that flips status to PENDING_REVIEW causes
   * the role write to no-op rather than slip through.
   */
  update(id: string, data: Prisma.RoleUpdateInput): Promise<Role> {
    return this.prisma.role.update({ where: { id }, data });
  }

  /**
   * Hard delete — Sprint 2 only allows DELETE on DRAFT projects. Same
   * Sprint-3 race-condition note applies (see `update` JSDoc).
   */
  async delete(id: string): Promise<void> {
    await this.prisma.role.delete({ where: { id } });
  }
}
