import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  memberPermissionsAllowed,
  ProjectActions,
  ProjectPermissions,
  projectPermissionAllows,
  type ProjectAction,
  type ProjectMemberPermission,
  type ProjectPermission,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { PrismaService } from "../../infra/prisma/prisma.service";

import {
  ProjectOwnerUnavailableError,
  ProjectPermissionDeniedError,
} from "./project-team.errors";

/** The two fields of a project the access rule reads. */
export interface ProjectRef {
  readonly id: string;
  /** The owner's producer profile. */
  readonly producerId: string;
}

/**
 * What a caller holds on a project. `ownerUnavailable` (members only): the
 * owner's account is suspended or their company hidden by moderation.
 */
export interface ProjectGrant {
  readonly permission: ProjectPermission;
  readonly ownerUnavailable: boolean;
}

/** A project the caller is a team member of, as the lists need it. */
export interface MemberProjectRef {
  readonly id: string;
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
//     PROJECT_PERMISSION_DENIED (they already know the project exists);
//   - the owner is suspended or their company hidden by moderation: members
//     keep the reads the owner keeps (READABLE_WHILE_OWNER_UNAVAILABLE) and
//     every other action is 403 PROJECT_OWNER_UNAVAILABLE, as the owner's
//     own writes are refused; the owner deleted: no member access at all.
// The matrix itself is shared (constants/project-team.ts) so the app hides
// what the server refuses.
// =============================================================================
@Injectable()
export class ProjectAccessService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The caller's grant on a project they already loaded, or null. The owner
   * is answered without a query; anyone else costs one indexed lookup (the
   * membership with its owner's standing). `actorProducerId` is the caller's
   * own producer profile (null without one).
   */
  async permissionOn(
    userId: string,
    actorProducerId: string | null,
    project: ProjectRef,
  ): Promise<ProjectGrant | null> {
    if (actorProducerId !== null && project.producerId === actorProducerId) {
      return OWNER_GRANT;
    }
    const member = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: project.id, userId } },
      select: {
        permission: true,
        project: { select: { producer: { select: OWNER_STANDING_SELECT } } },
      },
    });
    return member
      ? memberGrant(member.permission, member.project.producer)
      : null;
  }

  /**
   * `permissionOn`, then `require`. Returns the permission.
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
   * The answer for a grant already read (`permissionOn`): 404 for none, 403
   * PROJECT_PERMISSION_DENIED when the permission does not allow `action`,
   * 403 PROJECT_OWNER_UNAVAILABLE for a member acting while the owner is
   * unavailable; else the permission.
   */
  require(
    grant: ProjectGrant | null,
    action: ProjectAction,
    notFoundMessage: string,
  ): ProjectPermission {
    if (grant === null) throw new NotFoundError(notFoundMessage);
    const refusal = refusalOf(grant, action);
    if (refusal === "PERMISSION") {
      throw new ProjectPermissionDeniedError(grant.permission, action);
    }
    if (refusal === "OWNER_UNAVAILABLE") {
      throw new ProjectOwnerUnavailableError(action);
    }
    return grant.permission;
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
    const found = await this.grantById(userId, projectId);
    if (!found) throw new NotFoundError(notFoundMessage);
    return {
      projectId,
      ownerProducerId: found.ownerProducerId,
      ownerUserId: found.ownerUserId,
      permission: this.require(found.grant, action, notFoundMessage),
    };
  }

  /**
   * `checkById` as a yes or no, for work done on a user's behalf without a
   * request of theirs to refuse (a notification about the project).
   */
  async mayAct(
    userId: string,
    projectId: string,
    action: ProjectAction,
  ): Promise<boolean> {
    const grant = (await this.grantById(userId, projectId))?.grant ?? null;
    return grant !== null && refusalOf(grant, action) === null;
  }

  /** One query: the project, its owner and the caller's membership. */
  private async grantById(
    userId: string,
    projectId: string,
  ): Promise<{
    ownerProducerId: string;
    ownerUserId: string;
    grant: ProjectGrant | null;
  } | null> {
    const row = await this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: {
        producerId: true,
        producer: { select: { userId: true, ...OWNER_STANDING_SELECT } },
        members: { where: { userId }, select: { permission: true } },
      },
    });
    if (!row) return null;
    const member = row.members[0];
    return {
      ownerProducerId: row.producerId,
      ownerUserId: row.producer.userId,
      grant:
        row.producer.userId === userId
          ? OWNER_GRANT
          : member
            ? memberGrant(member.permission, row.producer)
            : null,
    };
  }

  /**
   * The projects (not deleted) on which `userId` is a team member whose
   * permission allows `action`, owner still standing (and, for anything
   * but a read, available). One indexed read on ProjectMember.userId; lists
   * add an `id IN (...)` branch only when it is not empty, so a producer
   * with no team pays nothing more.
   */
  async memberProjects(
    userId: string,
    action: ProjectAction,
  ): Promise<MemberProjectRef[]> {
    const permissions = memberPermissionsAllowed(action);
    if (permissions.length === 0) return [];
    const owner: Prisma.ProducerProfileWhereInput =
      READABLE_WHILE_OWNER_UNAVAILABLE.has(action)
        ? { deletedAt: null, user: { deletedAt: null } }
        : {
            deletedAt: null,
            hiddenAt: null,
            user: { deletedAt: null, suspendedAt: null },
          };
    const rows = await this.prisma.projectMember.findMany({
      where: {
        userId,
        permission: { in: permissions },
        project: { deletedAt: null, producer: owner },
      },
      select: { project: { select: { id: true, producerId: true } } },
    });
    return rows.map((row) => row.project);
  }
}

/**
 * Member actions that stay open while the owner is unavailable: what the
 * owner can still do themselves (read), and leaving the team.
 */
const READABLE_WHILE_OWNER_UNAVAILABLE: ReadonlySet<ProjectAction> = new Set([
  ProjectActions.PROJECT_VIEW,
  ProjectActions.APPLICANT_VIEW,
  ProjectActions.NOTE_VIEW,
  ProjectActions.BOOKING_VIEW,
  ProjectActions.TEAM_VIEW,
  ProjectActions.TEAM_LEAVE,
]);

/** Why a grant does not cover an action, or null when it does. */
function refusalOf(
  grant: ProjectGrant,
  action: ProjectAction,
): "PERMISSION" | "OWNER_UNAVAILABLE" | null {
  if (!projectPermissionAllows(grant.permission, action)) return "PERMISSION";
  if (grant.ownerUnavailable && !READABLE_WHILE_OWNER_UNAVAILABLE.has(action)) {
    return "OWNER_UNAVAILABLE";
  }
  return null;
}

const OWNER_GRANT: ProjectGrant = {
  permission: ProjectPermissions.Owner,
  ownerUnavailable: false,
};

/** The owner columns a member's grant depends on. */
const OWNER_STANDING_SELECT = {
  deletedAt: true,
  hiddenAt: true,
  user: { select: { deletedAt: true, suspendedAt: true } },
} as const satisfies Prisma.ProducerProfileSelect;

interface OwnerStanding {
  readonly deletedAt: Date | null;
  readonly hiddenAt: Date | null;
  readonly user: {
    readonly deletedAt: Date | null;
    readonly suspendedAt: Date | null;
  };
}

/** A member's grant; null once the owner's account is gone. */
function memberGrant(
  permission: ProjectMemberPermission,
  owner: OwnerStanding,
): ProjectGrant | null {
  if (owner.deletedAt || owner.user.deletedAt) return null;
  return {
    permission,
    ownerUnavailable:
      owner.hiddenAt !== null || owner.user.suspendedAt !== null,
  };
}

/**
 * The caller's permission from a project row read with its owner's userId and
 * the caller's membership (`members: { where: { userId } }`), or null. For
 * labels on lists already scoped by `memberProjects`.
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

/**
 * UX phase B6: a talent who blocked a team member's own producer profile is
 * out of that member's sight on the project (its application, thread and
 * booking answer 404 and drop out of their lists). The owner keeps the
 * existing rule (read-only while blocked).
 */
export function hiddenFromMember(
  blockedProducers: readonly string[],
  actorProducerId: string,
  projectProducerId: string,
): boolean {
  return (
    actorProducerId !== projectProducerId &&
    blockedProducers.includes(actorProducerId)
  );
}
