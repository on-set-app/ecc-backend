import type { Prisma } from "@prisma/client";

import { applyDeadlineCutoff, shootEndCutoff } from "@shared";

/**
 * QA 2026-11-02: the one definition of "this role is open to talent right
 * now". Discovery (feed + role detail) and the role-match fan-out read it;
 * the apply path should too, so a role can never be listed and refused, or
 * accepted and unlisted.
 *
 * Open means:
 *   - the role is not closed and its project is PUBLISHED and not deleted;
 *   - the shoot has not ended (Cairo calendar) — the hourly sweep closes
 *     these, this keeps them out in the meantime;
 *   - the apply deadline has not passed (Cairo calendar, round 4 G: open
 *     through the whole deadline day) — same, without waiting an hour;
 *   - the producer behind it is neither deleted nor suspended;
 *   - neither the project nor the producer profile is hidden by moderation.
 *
 * `project` filters are combined with AND so callers can still spread their
 * own project-level facets (governorate, type) next to this.
 */
export function openRoleProjectWhere(now: Date): Prisma.ProjectWhereInput {
  return {
    deletedAt: null,
    hiddenAt: null,
    status: "PUBLISHED",
    AND: [
      { OR: [{ shootEnd: null }, { shootEnd: { gte: shootEndCutoff(now) } }] },
      {
        OR: [
          { applyDeadline: null },
          { applyDeadline: { gte: applyDeadlineCutoff(now) } },
        ],
      },
    ],
    producer: {
      deletedAt: null,
      hiddenAt: null,
      user: { deletedAt: null, suspendedAt: null },
    },
  };
}

export function openRoleWhere(now: Date): Prisma.RoleWhereInput {
  return { closedAt: null, project: openRoleProjectWhere(now) };
}
