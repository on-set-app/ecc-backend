import type { ProjectMemberPermission } from "@shared";

import type { PrismaService } from "../../src/infra/prisma/prisma.service";
import { ProjectAccessService } from "../../src/modules/project-team/project-access.service";

/** A project's owner, and how their account stands. */
export interface FakeProjectOwner {
  producerId: string;
  userId: string;
  /** The owner's account is suspended. */
  suspended?: boolean;
  /** The owner's company is hidden by moderation. */
  hidden?: boolean;
  /** The owner's account or company is deleted. */
  deleted?: boolean;
}

/**
 * UX phase B6: the team a unit spec's ProjectAccessService answers from.
 * Mutable, so a test can hand a project to someone else or add a member
 * after building its service.
 */
export interface FakeProjectTeam {
  /** Projects reachable by id (checkById, memberProjects): their owner. */
  projects: Record<string, FakeProjectOwner>;
  /** `${projectId}:${userId}` → the member's permission. */
  members: Record<string, ProjectMemberPermission>;
}

/** The owner columns ProjectAccessService reads (OWNER_STANDING_SELECT). */
function standingOf(owner: FakeProjectOwner | undefined) {
  const at = (flag: boolean | undefined) => (flag ? new Date(0) : null);
  return {
    deletedAt: at(owner?.deleted),
    hiddenAt: at(owner?.hidden),
    user: { deletedAt: null, suspendedAt: at(owner?.suspended) },
  };
}

/**
 * A real ProjectAccessService over an in-memory Prisma stand-in, so unit specs
 * exercise the actual permission rule. With an empty team (the default)
 * every caller who is not the owner gets the stranger's 404, as before teams.
 */
export function fakeProjectAccess(team: Partial<FakeProjectTeam> = {}): {
  access: ProjectAccessService;
  team: FakeProjectTeam;
} {
  const state: FakeProjectTeam = {
    projects: team.projects ?? {},
    members: team.members ?? {},
  };
  const memberOf = (projectId: string, userId: string) => {
    const permission = state.members[`${projectId}:${userId}`];
    return permission ? { permission } : null;
  };
  const prisma = {
    projectMember: {
      findUnique: async (args: {
        where: { projectId_userId: { projectId: string; userId: string } };
      }) => {
        const { projectId, userId } = args.where.projectId_userId;
        const member = memberOf(projectId, userId);
        if (!member) return null;
        return {
          ...member,
          project: { producer: standingOf(state.projects[projectId]) },
        };
      },
      // memberProjects: the caller's rows whose permission is listed, on
      // projects whose owner meets the filter (hiddenAt and suspendedAt
      // checked only when the filter asks for them).
      findMany: async (args: {
        where: {
          userId: string;
          permission: { in: ProjectMemberPermission[] };
          project: { producer: { hiddenAt?: null } };
        };
      }) => {
        const needsAvailable = "hiddenAt" in args.where.project.producer;
        return Object.entries(state.members).flatMap(([key, permission]) => {
          const [projectId, userId] = key.split(":");
          const owner = state.projects[projectId];
          if (
            userId !== args.where.userId ||
            !owner ||
            owner.deleted ||
            !args.where.permission.in.includes(permission) ||
            (needsAvailable && (owner.hidden || owner.suspended))
          ) {
            return [];
          }
          return [{ project: { id: projectId, producerId: owner.producerId } }];
        });
      },
    },
    project: {
      findFirst: async (args: {
        where: { id: string };
        select: { members: { where: { userId: string } } };
      }) => {
        const owner = state.projects[args.where.id];
        if (!owner) return null;
        const member = memberOf(
          args.where.id,
          args.select.members.where.userId,
        );
        return {
          producerId: owner.producerId,
          producer: { userId: owner.userId, ...standingOf(owner) },
          members: member ? [member] : [],
        };
      },
    },
  };
  return {
    access: new ProjectAccessService(prisma as unknown as PrismaService),
    team: state,
  };
}
