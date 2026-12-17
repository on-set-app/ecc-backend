import type { Project } from "@prisma/client";

import { hasApplyDeadlinePassed } from "@shared";

// =============================================================================
// When a producer may add a role to a project — the one definition behind
// ProjectService.addRole (which refuses) and ProjectView.canAddRoles (which
// tells the app whether to offer it), so the two cannot drift apart.
// -----------------------------------------------------------------------------
//   STATUS    PUBLISHED (decision G: a live call can grow a role, and goes
//             back to review), or DRAFT with roles not frozen. Every other
//             status — PENDING_REVIEW, REJECTED, CLOSED — takes no roles.
//   DEADLINE  owner rule 2026-12-17: only until the project's apply deadline,
//             by the shared Cairo-day rule (shared/scheduling/apply-deadline):
//             open through the whole deadline day, passed from the first
//             instant of the next Cairo day. No deadline (legacy rows) means
//             no limit. Drafts and live projects alike.
// =============================================================================

type AddRoleFacts = Pick<Project, "status" | "rolesFrozen" | "applyDeadline">;

/** The status half: does the project take new roles at all? */
export function acceptsNewRoles(
  project: Pick<Project, "status" | "rolesFrozen">,
): boolean {
  return (
    project.status === "PUBLISHED" ||
    (project.status === "DRAFT" && !project.rolesFrozen)
  );
}

/**
 * The deadline half: has the project's apply deadline passed at `now`?
 * True only for a project that has one, which the type records.
 */
export function isRoleDeadlinePassed<P extends Pick<Project, "applyDeadline">>(
  project: P,
  now: Date,
): project is P & { applyDeadline: Date } {
  return (
    project.applyDeadline != null &&
    hasApplyDeadlinePassed(project.applyDeadline, now)
  );
}

/** Both halves: would POST /projects/:id/roles be allowed at `now`? */
export function canAddRoles(project: AddRoleFacts, now: Date): boolean {
  return acceptsNewRoles(project) && !isRoleDeadlinePassed(project, now);
}
