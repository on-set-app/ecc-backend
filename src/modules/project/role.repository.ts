import { Injectable } from "@nestjs/common";
import type { Prisma, Project, Role } from "@prisma/client";

import { NotFoundError } from "../../common/errors/app-error";
import {
  RoleNotDeletableError,
  RoleNotEditableError,
} from "../../common/errors/domain-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";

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
   * confirms the project is editable, then writes the patch. Between the two
   * the producer's own submit() or an admin action can flip the status —
   * without a row-level guard the patch would slip through after the freeze.
   *
   * The predicate mirrors ProjectService.updateRole exactly: a PUBLISHED
   * project's roles are editable regardless of rolesFrozen (decision G —
   * submit sets rolesFrozen and approval never clears it, so testing the
   * flag here refused every live edit), and a DRAFT's only while unfrozen.
   * PENDING_REVIEW / CLOSED / REJECTED match nothing.
   *
   * `updateMany` with a relation filter: zero rows matched means the project
   * left an editable state (409 RoleNotEditableError) or the role vanished
   * (404). Returns the freshly-read row — updateMany doesn't return data.
   */
  async update(id: string, data: Prisma.RoleUpdateInput): Promise<Role> {
    const result = await this.prisma.role.updateMany({
      where: {
        id,
        project: {
          deletedAt: null,
          OR: [
            { status: "PUBLISHED" },
            { status: "DRAFT", rolesFrozen: false },
          ],
        },
      },
      data: data as Prisma.RoleUpdateManyMutationInput,
    });
    if (result.count === 0) {
      const fresh = await this.findByIdWithProject(id);
      if (!fresh) throw new NotFoundError("Role not found");
      throw new RoleNotEditableError(
        "Role not editable — the project changed state while saving",
      );
    }
    return this.prisma.role.findUniqueOrThrow({ where: { id } });
  }

  /**
   * Hard delete — same race-resistant pattern as update(). Producer must be
   * acting on a DRAFT, unfrozen project; if that's no longer true at write
   * time, deleteMany matches zero rows and we surface a 409 RoleNotDeletableError.
   */
  async delete(id: string): Promise<void> {
    const result = await this.prisma.role.deleteMany({
      where: {
        id,
        project: { deletedAt: null, status: "DRAFT", rolesFrozen: false },
      },
    });
    if (result.count === 0) {
      const fresh = await this.findByIdWithProject(id);
      if (!fresh) throw new NotFoundError("Role not found");
      throw new RoleNotDeletableError(
        "Role cannot be deleted — the project changed state; close it instead",
      );
    }
  }
}
