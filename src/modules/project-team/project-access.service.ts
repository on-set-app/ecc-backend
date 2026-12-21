import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  memberPermissionsAllowed,
  ProjectPermissions,
  projectPermissionAllows,
  type ProjectAction,
  type ProjectMemberPermission,
  type ProjectPermission,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { PrismaService } from "../../infra/prisma/prisma.service";

import { ProjectPermissionDeniedError } from "./project-team.errors";

/** The two fields of a project the access rule reads. */
export interface ProjectRef {
  readonly id: string;
  /** The owner's producer profile. */
  readonly producerId: string;
}

/** What `checkById` learns about a project and the caller's place on it. */
export interface ProjectAccess {
  readonly projectId: string;
  readonly ownerProducerId: string;
  readonly ownerUserId: string;
  readonly permission: ProjectPermission;
}

// =============================================================================
// ProjectAccessService — UX phase B6, the one permission check for every
// producer action on a project (docs/ux-phase/B6-project-team.md).
// -----------------------------------------------------------------------------
// The owner is the user behind Project.producerId and may do everything. A
// member's permission is read from ProjectMember on EVERY call (never cached),
// so a removal or a lower permission takes effect on the next request.
//
// Answers:
//   - no access (not the owner, not a member, or no such project): 404 with
//     the caller's own "X not found" message, the answer a stranger always
//     got, so ids cannot be probed;
//   - a member whose permission does not allow the action: 403
//     PROJECT_PERMISSION_DENIED (they already know the project exists).
// The matrix itself is shared (constants/project-team.ts) so the app hides
// what the server refuses.
// =============================================================================
@Injectable()
export class ProjectAccessService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The caller's permission on a project they already loaded, or null. The
   * owner is answered without a query; anyone else costs one indexed lookup.
   * `actorProducerId` is the caller's own producer profile (null without one).
   */
  async permissionOn(
    userId: string,
    actorProducerId: string | null,
    project: ProjectRef,
  ): Promise<ProjectPermission | null> {
    if (actorProducerId !== null && project.producerId === actorProducerId) {
      return ProjectPermissions.Owner;
    }
    const member = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: project.id, userId } },
      select: { permission: true },
    });
    return member?.permission ?? null;
  }

  /**
   * `permissionOn`, then 404 (`notFoundMessage`) without access and 403 when
   * the permission does not allow `action`. Returns the permission.
   */
  async check(
    userId: string,
    actorProducerId: string | null,
    project: ProjectRef,
    action: ProjectAction,
    notFoundMessage: string,
  ): Promise<ProjectPermission> {
    return this.require(
      await this.permissionOn(userId, actorProducerId, project),
      action,
      notFoundMessage,
    );
  }

  /**
   * The answer for a permission already read (`permissionOn`): 404 for none,
   * 403 when it does not allow `action`, else the permission.
   */
  require(
    permission: ProjectPermission | null,
    action: ProjectAction,
    notFoundMessage: string,
  ): ProjectPermission {
    if (permission === null) throw new NotFoundError(notFoundMessage);
    if (!projectPermissionAllows(permission, action)) {
      throw new ProjectPermissionDeniedError(permission, action);
    }
    return permission;
  }

  /**
   * The same rule for a project known only by id (not deleted). One query
   * reads the project, its owner and the caller's membership.
   */
  async checkById(
    userId: string,
    projectId: string,
    action: ProjectAction,
    notFoundMessage = "Project not found",
  ): Promise<ProjectAccess> {
    const row = await this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: {
        producerId: true,
        producer: { select: { userId: true } },
        members: { where: { userId }, select: { permission: true } },
      },
    });
    if (!row) throw new NotFoundError(notFoundMessage);
    return {
      projectId,
      ownerProducerId: row.producerId,
      ownerUserId: row.producer.userId,
      permission: this.require(
        permissionOf(userId, row),
        action,
        notFoundMessage,
      ),
    };
  }

  /**
   * Prisma filter for lists: the projects on which `userId` may take
   * `action` (owned, or a membership whose permission allows it). Callers add
   * their own `deletedAt` and status filters.
   */
  projectsWhere(
    userId: string,
    action: ProjectAction,
  ): Prisma.ProjectWhereInput {
    const owned: Prisma.ProjectWhereInput = { producer: { userId } };
    const member = this.memberProjectsWhere(userId, action);
    return member ? { OR: [owned, member] } : owned;
  }

  /**
   * The member half of `projectsWhere`, for lists that keep their own
   * indexed owner filter (a row's producerId): projects where `userId` is a
   * member whose permission allows `action`, or null when no member may.
   */
  memberProjectsWhere(
    userId: string,
    action: ProjectAction,
  ): Prisma.ProjectWhereInput | null {
    const permissions = memberPermissionsAllowed(action);
    if (permissions.length === 0) return null;
    return { members: { some: { userId, permission: { in: permissions } } } };
  }
}

/**
 * The caller's permission from a project row read with its owner's userId and
 * the caller's membership (`members: { where: { userId } }`), or null.
 */
export function permissionOf(
  userId: string,
  row: {
    producer: { userId: string };
    members: readonly { permission: ProjectMemberPermission }[];
  },
): ProjectPermission | null {
  if (row.producer.userId === userId) return ProjectPermissions.Owner;
  return row.members[0]?.permission ?? null;
}
