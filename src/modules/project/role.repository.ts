import { Injectable } from "@nestjs/common";
import type { Prisma, Project, Role } from "@prisma/client";

import { NotFoundError } from "../../common/errors/app-error";
import {
  ProjectNotEditableError,
  RoleNotClosableError,
  RoleNotDeletableError,
  RoleNotEditableError,
  RoleNotReopenableError,
} from "../../common/errors/domain-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";

import { openRoleProjectWhere } from "./open-role.predicate";

/**
 * Role lookups always need the parent project — ownership lives on the
 * project, and the state-machine guard reads `project.status` /
 * `project.rolesFrozen`. Returning the joined shape from one query keeps
 * the service layer free of round-trips.
 */
export type RoleWithProject = Role & { project: Project };

export interface RoleUpdateOptions {
  /** Project id to flip PUBLISHED → PENDING_REVIEW atomically with the write. */
  readonly sendProjectToReview?: string;
}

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

  /**
   * QA 2026-11-02: with `sendProjectToReview`, the new role and the
   * PUBLISHED → PENDING_REVIEW flip commit together. The flip is guarded on
   * PUBLISHED, so a close/reject landing first rolls the role back (409).
   */
  async create(
    data: Prisma.RoleCreateInput,
    options: RoleUpdateOptions = {},
  ): Promise<Role> {
    const { sendProjectToReview } = options;
    if (!sendProjectToReview) return this.prisma.role.create({ data });
    return this.prisma.$transaction(async (tx) => {
      const role = await tx.role.create({ data });
      await this.flipToReview(tx, sendProjectToReview, () => {
        throw new ProjectNotEditableError(
          "Project not editable — it changed state while saving",
        );
      });
      return role;
    });
  }

  private async flipToReview(
    tx: Prisma.TransactionClient,
    projectId: string,
    onLostRace: () => never,
  ): Promise<void> {
    const flipped = await tx.project.updateMany({
      where: { id: projectId, status: "PUBLISHED", deletedAt: null },
      data: {
        status: "PENDING_REVIEW",
        // When it (re-)entered review: the queue waits from here.
        submittedAt: new Date(),
        moderatedAt: null,
        moderatedBy: null,
        rejectionReason: null,
      },
    });
    if (flipped.count === 0) onLostRace();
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
  async update(
    id: string,
    data: Prisma.RoleUpdateInput,
    options: RoleUpdateOptions = {},
  ): Promise<Role> {
    const { sendProjectToReview } = options;
    if (!sendProjectToReview) {
      await this.guardedWrite(this.prisma, id, data);
      return this.prisma.role.findUniqueOrThrow({ where: { id } });
    }
    // Decision G: a text edit on a live role sends the project back to
    // review. Role write + status flip share a transaction, and the flip is
    // guarded on PUBLISHED: if a close/reject landed after the role guard
    // passed, the flip matches nothing and the throw rolls the role edit
    // back — the two can never diverge, and a closed project is never
    // resurrected into the moderation queue.
    return this.prisma.$transaction(async (tx) => {
      await this.guardedWrite(tx, id, data);
      await this.flipToReview(tx, sendProjectToReview, () => {
        throw new RoleNotEditableError(
          "Role not editable — the project changed state while saving",
        );
      });
      return tx.role.findUniqueOrThrow({ where: { id } });
    });
  }

  private async guardedWrite(
    client: Pick<Prisma.TransactionClient, "role">,
    id: string,
    data: Prisma.RoleUpdateInput,
  ): Promise<void> {
    const result = await client.role.updateMany({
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
  }

  /**
   * Close one role on a live project. Guarded on `closedAt: null` and a
   * PUBLISHED parent so a concurrent project close/reject cannot be undone
   * by a stale read. Only `closedAt` changes: applications, invitations and
   * bookings keep their own state, exactly as with a project close.
   *
   * Zero rows matched and the role is already closed (a second tap, or the
   * deadline sweep got there first) is success — close is idempotent.
   */
  async close(id: string, closedAt: Date): Promise<Role> {
    const result = await this.prisma.role.updateMany({
      where: {
        id,
        closedAt: null,
        project: { deletedAt: null, status: "PUBLISHED" },
      },
      data: { closedAt },
    });
    if (result.count === 0) {
      const fresh = await this.findByIdWithProject(id);
      if (!fresh) throw new NotFoundError("Role not found");
      if (fresh.closedAt === null) {
        throw new RoleNotClosableError(
          "Role cannot be closed — the project changed state",
        );
      }
    }
    return this.prisma.role.findUniqueOrThrow({ where: { id } });
  }

  /**
   * Reopen one closed role. Guarded on the same "open to talent" predicate
   * discovery and the apply path use, so a reopened role is never one that
   * would be listed and then refused. Clears `autoClosedAt` too: once open,
   * the role is no longer one the deadline sweep closed.
   */
  async reopen(id: string, now: Date): Promise<Role> {
    const result = await this.prisma.role.updateMany({
      where: {
        id,
        closedAt: { not: null },
        project: openRoleProjectWhere(now),
      },
      data: { closedAt: null, autoClosedAt: null },
    });
    if (result.count === 0) {
      const fresh = await this.findByIdWithProject(id);
      if (!fresh) throw new NotFoundError("Role not found");
      if (fresh.closedAt !== null) {
        throw new RoleNotReopenableError(
          "Role cannot be reopened — the project changed state",
          undefined,
          { reason: "CHANGED" },
        );
      }
    }
    return this.prisma.role.findUniqueOrThrow({ where: { id } });
  }

  /**
   * Hard delete — same race-resistant pattern as update(). Producer must be
   * acting on a DRAFT, unfrozen, never-published project and the role must
   * carry no application; if that's no longer true at write time,
   * deleteMany matches zero rows and we surface a 409 RoleNotDeletableError.
   */
  async delete(id: string): Promise<void> {
    // QA 2026-11-02 (P0): applications, threads and bookings cascade from
    // this row, so the write itself refuses a role with any application or
    // on a project that was ever published — not just the service check.
    const result = await this.prisma.role.deleteMany({
      where: {
        id,
        applications: { none: {} },
        bookings: { none: {} },
        invitations: { none: {} },
        project: {
          deletedAt: null,
          status: "DRAFT",
          rolesFrozen: false,
          firstPublishedAt: null,
        },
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
