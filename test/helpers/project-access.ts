import type { ProjectMemberPermission } from "@shared";

import type { PrismaService } from "../../src/infra/prisma/prisma.service";
import { ProjectAccessService } from "../../src/modules/project-team/project-access.service";

/**
 * UX phase B6: the team a unit spec's ProjectAccessService answers from.
 * Mutable, so a test can hand a project to someone else or add a member
 * after building its service.
 */
export interface FakeProjectTeam {
  /** Projects reachable by id (checkById): their owner. */
  projects: Record<string, { producerId: string; userId: string }>;
  /** `${projectId}:${userId}` → the member's permission. */
  members: Record<string, ProjectMemberPermission>;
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
      }) =>
        memberOf(
          args.where.projectId_userId.projectId,
          args.where.projectId_userId.userId,
        ),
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
          producer: { userId: owner.userId },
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
