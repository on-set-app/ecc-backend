import type { Project, Role } from '@prisma/client';

import type {
  Dialect,
  Gender,
  PayStatus,
  ProjectStatus,
  ProjectType,
  ProjectView,
  RoleView,
  TalentCategory,
} from '@shared';

// Every query that returns this type eagerly includes roles (DRAFT projects
// just have an empty array). Making the field non-optional surfaces any
// future query that forgets the `include` as a tsc error rather than as a
// silent runtime undefined.
export type ProjectWithRoles = Project & { roles: Role[] };

export function toRoleView(role: Role): RoleView {
  return {
    id: role.id,
    projectId: role.projectId,
    titleAr: role.titleAr,
    titleEn: role.titleEn ?? null,
    headcount: role.headcount,
    gender: (role.gender as Gender | null) ?? null,
    ageMin: role.ageMin ?? null,
    ageMax: role.ageMax ?? null,
    category: role.category as TalentCategory,
    requiredSkills: role.requiredSkills,
    dialects: role.dialects as Dialect[],
    payStatus: role.payStatus as PayStatus,
    payAmountEgp: role.payAmountEgp ?? null,
    descriptionAr: role.descriptionAr,
    descriptionEn: role.descriptionEn ?? null,
    closedAt: role.closedAt ? role.closedAt.toISOString() : null,
    createdAt: role.createdAt.toISOString(),
  };
}

export function toProjectView(project: ProjectWithRoles): ProjectView {
  return {
    id: project.id,
    producerId: project.producerId,
    titleAr: project.titleAr,
    titleEn: project.titleEn ?? null,
    type: project.type as ProjectType,
    descriptionAr: project.descriptionAr,
    descriptionEn: project.descriptionEn ?? null,
    city: project.city,
    governorate: project.governorate,
    shootStart: project.shootStart ? project.shootStart.toISOString() : null,
    shootEnd: project.shootEnd ? project.shootEnd.toISOString() : null,
    status: project.status as ProjectStatus,
    rolesFrozen: project.rolesFrozen,
    moderatedAt: project.moderatedAt ? project.moderatedAt.toISOString() : null,
    moderatedBy: project.moderatedBy ?? null,
    rejectionReason: project.rejectionReason ?? null,
    roles: project.roles.map(toRoleView),
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
  };
}
