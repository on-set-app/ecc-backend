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
   * Update by id, GUARDED against a concurrent project-status flip.
   *
   * The race we close: the service reads role+project (findByIdWithProject),
   * confirms the project is DRAFT + !rolesFrozen, then writes the patch. In
   * Sprint 2 nothing could flip the status between read and write. In Sprint
   * 3 the producer's own submit() call (or an admin approve()) can flip
   * DRAFT → PENDING_REVIEW concurrently — without a row-level guard the
   * role patch would slip through after the freeze should have applied.
   *
   * Implementation: `updateMany` with a relation-filter where predicate.
   * If the parent project is no longer DRAFT-and-unfrozen at write time the
   * UPDATE matches zero rows; we then re-read and throw RoleNotEditableError
   * so the caller surfaces the same error a service-layer guard would have.
   *
   * Returns the freshly-read row (Prisma's updateMany doesn't return data).
   * The extra read is cheap (PK lookup) and keeps the caller signature
   * unchanged — they still receive a Role.
   */
  async update(id: string, data: Prisma.RoleUpdateInput): Promise<Role> {
    const result = await this.prisma.role.updateMany({
      where: {
        id,
        project: { deletedAt: null, status: 'DRAFT', rolesFrozen: false },
      },
      data: data as Prisma.RoleUpdateManyMutationInput,
    });
    if (result.count === 0) {
      // Distinguish missing/already-deleted from "found but project locked":
      // a fresh read tells us which. If the role still exists, the project
      // was locked between read and write — surface that as a state error.
      const fresh = await this.findByIdWithProject(id);
      if (!fresh) {
        // Re-throw via the service layer's NotFound path. We rely on the
        // upstream findByIdWithProject result to be non-null; if a
        // concurrent delete raced us, escalate a Prisma-style not-found.
        throw new Error('ROLE_NOT_FOUND');
      }
      throw new Error('PROJECT_NOT_EDITABLE_RACE');
    }
    const fresh = await this.prisma.role.findUniqueOrThrow({ where: { id } });
    return fresh;
  }

  /**
   * Hard delete — same race-resistant pattern as update(). Producer must be
   * acting on a DRAFT, unfrozen project; if that's no longer true at write
   * time, deleteMany matches zero rows and we surface PROJECT_NOT_EDITABLE_RACE.
   */
  async delete(id: string): Promise<void> {
    const result = await this.prisma.role.deleteMany({
      where: {
        id,
        project: { deletedAt: null, status: 'DRAFT', rolesFrozen: false },
      },
    });
    if (result.count === 0) {
      const fresh = await this.findByIdWithProject(id);
      if (!fresh) throw new Error('ROLE_NOT_FOUND');
      throw new Error('PROJECT_NOT_EDITABLE_RACE');
    }
  }
}
