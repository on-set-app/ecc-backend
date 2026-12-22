import type { Project, Role } from "@prisma/client";

import {
  genderOf,
  normalizeTalentCategories,
  type Dialect,
  type PayStatus,
  type ProjectStatus,
  type ProjectType,
  type ShootMode,
  type ProjectView,
  type RoleAgeGroup,
  type RoleView,
} from "@shared";

import { canAddRoles } from "./add-role.rules";
import { roleCriteriaView } from "./role-criteria";
import { isArchivedDraft } from "./project-lifecycle.rules";

// Every query that returns this type eagerly includes roles (DRAFT projects
// just have an empty array). Making the field non-optional surfaces any
// future query that forgets the `include` as a tsc error rather than as a
// silent runtime undefined.
export type ProjectWithRoles = Project & { roles: Role[] };

export function toRoleView(role: Role): RoleView {
  // Normalize at the read boundary: the PG enum still holds the four
  // legacy values on paper, so map defensively to canonical (post-backfill
  // this is a no-op). The scalar stays = categories[0] for shipped clients.
  const categories = normalizeTalentCategories(
    role.categories?.length ? role.categories : [role.category],
  );
  return {
    id: role.id,
    projectId: role.projectId,
    title: role.title,
    headcount: role.headcount,
    // UX phase B3a: the list shipped builds know (a stored NON_BINARY, which
    // only the value mapping writes, reads OTHER).
    gender: role.gender ? genderOf(role.gender) : null,
    ageMin: role.ageMin ?? null,
    ageMax: role.ageMax ?? null,
    heightMinCm: role.heightMinCm ?? null,
    heightMaxCm: role.heightMaxCm ?? null,
    weightMinKg: role.weightMinKg ?? null,
    weightMaxKg: role.weightMaxKg ?? null,
    // UX phase B3a.
    ...roleCriteriaView(role),
    category: categories[0],
    categories,
    requiredSkills: role.requiredSkills,
    preferredSkills: role.preferredSkills,
    ageGroup: (role.ageGroup as RoleAgeGroup | null) ?? null,
    dialects: role.dialects as Dialect[],
    payStatus: role.payStatus as PayStatus,
    payAmountEgp: role.payAmountEgp ?? null,
    description: role.description,
    closedAt: role.closedAt ? role.closedAt.toISOString() : null,
    autoClosedAt: role.autoClosedAt ? role.autoClosedAt.toISOString() : null,
    createdAt: role.createdAt.toISOString(),
  };
}

/**
 * Who is reading a ProjectView. Only an admin learns which admin moderated
 * it; the owning producer sees when, never who.
 */
export type ProjectViewAudience = "OWNER" | "ADMIN";

/**
 * `now` only feeds canAddRoles (the deadline half of it); tests pin it,
 * every caller in the app leaves it to the clock.
 */
export function toProjectView(
  project: ProjectWithRoles,
  audience: ProjectViewAudience = "OWNER",
  now: Date = new Date(),
): ProjectView {
  return {
    id: project.id,
    producerId: project.producerId,
    title: project.title,
    type: project.type as ProjectType,
    typeKey: project.typeKey,
    description: project.description,
    city: project.city,
    governorate: project.governorate,
    // ON-SET Phase 8. Unconditional here because ProjectView is only ever
    // served to the owning producer and to admins. Talent-facing reads go
    // through the discovery DTOs (which omit it) or through BookingMapper
    // (which gates it on an ACCEPTED booking).
    addressLine: project.addressLine ?? null,
    coverUrl: project.coverUrl ?? null,
    shootStart: project.shootStart ? project.shootStart.toISOString() : null,
    shootEnd: project.shootEnd ? project.shootEnd.toISOString() : null,
    shootMode: project.shootMode as ShootMode,
    shootDays: project.shootDays,
    applyDeadline: project.applyDeadline
      ? project.applyDeadline.toISOString()
      : null,
    // Same audience rule as addressLine above — owner and admins only.
    lat: project.lat ?? null,
    lng: project.lng ?? null,
    status: project.status as ProjectStatus,
    rolesFrozen: project.rolesFrozen,
    // Owner rule 2026-12-17 — exactly what addRole checks (add-role.rules).
    canAddRoles: canAddRoles(project, now),
    moderatedAt: project.moderatedAt ? project.moderatedAt.toISOString() : null,
    moderatedBy: audience === "ADMIN" ? (project.moderatedBy ?? null) : null,
    closedAt: project.closedAt ? project.closedAt.toISOString() : null,
    firstPublishedAt: project.firstPublishedAt?.toISOString() ?? null,
    rejectionReason: project.rejectionReason ?? null,
    hiddenAt: project.hiddenAt?.toISOString() ?? null,
    hiddenReason: project.hiddenReason ?? null,
    // UX phase B3b: read only on a draft (see isArchivedDraft).
    archivedAt: isArchivedDraft(project)
      ? (project.archivedAt?.toISOString() ?? null)
      : null,
    roles: project.roles.map(toRoleView),
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
  };
}
