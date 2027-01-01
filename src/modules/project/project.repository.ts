import { Injectable } from "@nestjs/common";
import type {
  Prisma,
  Project,
  ProjectMemberPermission,
  ProjectStatus,
} from "@prisma/client";

import {
  ApplicationStatuses,
  LIVE_APPLICATION_STATUSES,
  type ApplicationStatus,
  type BookingStatus,
  type ProjectStats,
  applyDeadlineCutoff,
  shootEndCutoff,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { ProjectNotEditableError } from "../../common/errors/domain-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";
import {
  recordActionConsents,
  type ConsentWrite,
} from "../consent/consent-write";

import { CLOSABLE_PROJECT_WHERE } from "./project-lifecycle.rules";
import type { ProjectWithRoles } from "./project.mapper";

/** One booking standing between a project and being closed. */
export interface LiveBookingBlocker {
  id: string;
  status: BookingStatus;
  role: { id: string; title: string };
  talent: { id: string; displayName: string };
}

/**
 * The aggregate's row shape. Identical to the wire DTO — there is nothing to
 * map, because these are counts, and inventing a separate internal type here
 * would be two names for one integer.
 */
export type ProjectStatsRow = ProjectStats;

/** UX phase B6: a dashboard list row (see listForUser). */
export type ProjectListRow = ProjectWithRoles & {
  producer: { userId: string; companyName: string };
  members: { permission: ProjectMemberPermission }[];
};

export type CloseProjectResult =
  | { raced: true; liveBookingCount: number }
  // UX phase B3b: the project left the closable states since the caller read
  // it (a live edit, a close or a submit got there first). Nothing written.
  | { raced: false; stale: true }
  | {
      raced: false;
      stale?: false;
      project: ProjectWithRoles;
      rolesClosed: number;
    };

/** UX phase B3b: what archiveProject did. */
export type ArchiveProjectResult =
  | { outcome: "ARCHIVED"; project: ProjectWithRoles }
  // An ISSUED or ACCEPTED booking landed after the caller's check.
  | { outcome: "LIVE_BOOKINGS" }
  // No longer PUBLISHED (archived, closed or sent to review meanwhile).
  | { outcome: "STALE" };

/** Thrown inside closeProject's transaction to roll the role writes back. */
class ProjectLeftClosableStates extends Error {}

@Injectable()
export class ProjectRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Always include roles + filter soft-deleted out — every consumer needs both. */
  findById(id: string): Promise<ProjectWithRoles | null> {
    return this.prisma.project.findFirst({
      where: { id, deletedAt: null },
      include: { roles: { orderBy: { createdAt: "asc" } } },
    });
  }

  /**
   * Producer dashboard list. Newest first; optional status filter. UX phase
   * B6: `scope` is the caller's own projects, or those and their member
   * projects (ProjectAccessService.memberProjects); each row carries its
   * owner and the reader's membership.
   */
  listForUser(
    userId: string,
    scope: Prisma.ProjectWhereInput,
    filter: { status?: ProjectStatus } = {},
  ): Promise<ProjectListRow[]> {
    return this.prisma.project.findMany({
      where: {
        AND: [
          scope,
          {
            deletedAt: null,
            ...(filter.status ? { status: filter.status } : {}),
          },
        ],
      },
      orderBy: { createdAt: "desc" },
      include: {
        roles: { orderBy: { createdAt: "asc" } },
        producer: { select: { userId: true, companyName: true } },
        members: { where: { userId }, select: { permission: true } },
      },
    });
  }

  /**
   * Create returns the eagerly-loaded ProjectWithRoles shape — keeps the
   * mapper free of `as ProjectWithRoles` casts and matches what every other
   * read returns. roles[] is empty by definition (cuid-generated id; nothing
   * could have been attached yet).
   */
  create(data: Prisma.ProjectCreateInput): Promise<ProjectWithRoles> {
    return this.prisma.project.create({
      data,
      include: { roles: { orderBy: { createdAt: "asc" } } },
    });
  }

  /**
   * `expectStatus` guards the write on the status the caller decided it from
   * (same race-resistant pattern as RoleRepository.update): a close, reject
   * or submit landing between the service's read and this write matches zero
   * rows and surfaces as 409 instead of a stale patch — e.g. a "live" edit
   * writing PENDING_REVIEW over a project that was just CLOSED.
   */
  async update(
    id: string,
    // Unchecked: scalar foreign keys (typeKey) work in the guarded
    // updateMany below, where relation writes would not.
    data: Prisma.ProjectUncheckedUpdateInput,
    options: { expectStatus?: ProjectStatus } = {},
  ): Promise<ProjectWithRoles> {
    if (options.expectStatus) {
      const where = { id, deletedAt: null, status: options.expectStatus };
      // An empty patch (a set-2 build echoing the stored type) writes
      // nothing: Prisma answers updateMany({ data: {} }) with count 0 and no
      // query, so check the guard with a count instead.
      const matched =
        Object.keys(data).length === 0
          ? await this.prisma.project.count({ where })
          : (
              await this.prisma.project.updateMany({
                where,
                data: data as Prisma.ProjectUncheckedUpdateManyInput,
              })
            ).count;
      const fresh = await this.findById(id);
      if (!fresh) throw new NotFoundError("Project not found");
      if (matched === 0) {
        throw new ProjectNotEditableError(
          "Project not editable — it changed state while saving",
        );
      }
      return fresh;
    }
    return this.prisma.project.update({
      // Soft-delete guard: never resurrect a deleted project. If the project
      // was deleted between findById and update, Prisma throws P2025 which
      // the global filter maps to 404.
      where: { id, deletedAt: null },
      data,
      include: { roles: { orderBy: { createdAt: "asc" } } },
    });
  }

  /**
   * Submit (DRAFT → PENDING_REVIEW) and, in the same transaction, the publish
   * screen's tick (UX phase B5). Guarded on DRAFT: of two concurrent submits
   * exactly one moves the project and stores its tick; the other gets null
   * (the service's usual 409). A project deleted since the service read it
   * is a 404 (NotFoundError), as it was before the guard. `unarchivedOnly`
   * (a team member's submit, UX phase B6) also guards on archivedAt null.
   */
  async submit(
    id: string,
    data: Prisma.ProjectUncheckedUpdateManyInput,
    consents: ConsentWrite,
    opts: { unarchivedOnly?: boolean } = {},
  ): Promise<ProjectWithRoles | null> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.project.updateMany({
        where: {
          id,
          deletedAt: null,
          status: "DRAFT",
          ...(opts.unarchivedOnly ? { archivedAt: null } : {}),
        },
        data,
      });
      const fresh = await tx.project.findFirst({
        where: { id, deletedAt: null },
        include: { roles: { orderBy: { createdAt: "asc" } } },
      });
      // Deleted since the service read it: 404, as before this step.
      if (!fresh) throw new NotFoundError("Project not found");
      if (count === 0) return null;
      await recordActionConsents(tx, consents, { type: "PROJECT", id });
      return fresh;
    });
  }

  // ===========================================================================
  // Apply deadlines (ON-SET Phase 7)
  // ===========================================================================

  /**
   * Decision G: who to tell when a live project's shoot dates move — every
   * talent with a live application on any of its roles.
   */
  async findLiveApplicants(
    projectId: string,
  ): Promise<Array<{ userId: string; applicationId: string }>> {
    const rows = await this.prisma.application.findMany({
      where: {
        role: { projectId },
        status: { in: [...LIVE_APPLICATION_STATUSES] },
        // Update 5: a talent whose account is deleted hears nothing.
        heldAt: null,
      },
      select: { id: true, talent: { select: { userId: true } } },
    });
    return rows.map((r) => ({ userId: r.talent.userId, applicationId: r.id }));
  }

  /**
   * Q2.7 (QA P-24): a producer can discard a draft. Soft delete — every
   * read already filters `deletedAt: null`, and the row keeps its history.
   */
  softDelete(id: string): Promise<Project> {
    return this.prisma.project.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  /**
   * QA 2026-11-02 (P0): discard a draft only while it is still a draft
   * nobody has touched — never published, no application on any role. The
   * predicate is re-asserted in the write so an approval or an application
   * landing after the service's read cannot be swept away. False = refused.
   */
  async softDeleteDraft(id: string): Promise<boolean> {
    const result = await this.prisma.project.updateMany({
      where: {
        id,
        deletedAt: null,
        status: { in: ["DRAFT", "REJECTED"] },
        firstPublishedAt: null,
        roles: { none: { applications: { some: {} } } },
      },
      data: { deletedAt: new Date() },
    });
    return result.count > 0;
  }

  /**
   * Close every still-open role whose project's apply deadline — or whose
   * shoot itself — has passed. Both are Cairo calendar days: the sweep closes
   * a role in the first run after its deadline day (or last shoot day) ends.
   *
   * `autoClosedAt` is stamped alongside `closedAt` and is the ONLY thing
   * that marks a closure as reversible — a role a producer closes by hand
   * (Phase 9) gets `closedAt` with this left NULL, so reopen can never
   * resurrect it.
   *
   * `closedAt: null` in the predicate is what makes the sweep idempotent:
   * a second run in the same hour matches nothing.
   *
   * Bounded by `limit`. An unbounded UPDATE would hold row locks across an
   * arbitrarily large set — the same reason the verification sweep is
   * batched.
   */
  async closeRolesPastDeadline(now: Date, limit: number): Promise<number> {
    const due = await this.prisma.role.findMany({
      where: {
        closedAt: null,
        project: {
          deletedAt: null,
          status: "PUBLISHED",
          // Q1.5 (QA T-18): a role whose shoot is over is closed too — it was
          // still listed with "Apply" months after the shoot.
          OR: [
            // Round 4 (G): passed = the deadline's Cairo day is over, not
            // its T00:00Z instant — "deadline today" stays open all day.
            { applyDeadline: { not: null, lt: applyDeadlineCutoff(now) } },
            // Ended = the last shoot day is over in Cairo, not its T00:00Z.
            { shootEnd: { not: null, lt: shootEndCutoff(now) } },
          ],
        },
      },
      select: { id: true },
      take: limit,
    });
    if (due.length === 0) return 0;
    const result = await this.prisma.role.updateMany({
      // Re-assert closedAt: null so a concurrent close between the read and
      // the write wins rather than being overwritten with a later timestamp.
      where: { id: { in: due.map((r) => r.id) }, closedAt: null },
      data: { closedAt: now, autoClosedAt: now },
    });
    return result.count;
  }

  /**
   * Move the deadline forward and bring back the roles the sweep closed —
   * one transaction, because a producer seeing "reopened" while the roles
   * stayed shut (or the reverse) is worse than either failure alone.
   *
   * Returns the number of roles actually reopened so the caller can reject
   * a no-op rather than reporting success for nothing.
   */
  async reopenAutoClosedRoles(
    projectId: string,
    applyDeadline: Date,
  ): Promise<{ reopened: number; project: ProjectWithRoles }> {
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.role.updateMany({
        where: { projectId, autoClosedAt: { not: null } },
        data: { closedAt: null, autoClosedAt: null },
      });
      const project = await tx.project.update({
        where: { id: projectId, deletedAt: null },
        data: { applyDeadline },
        include: { roles: { orderBy: { createdAt: "asc" } } },
      });
      return { reopened: result.count, project };
    });
  }

  // ===========================================================================
  // Close (ON-SET Phase 9)
  // ===========================================================================

  /**
   * Bookings on this project that still bind someone — the close blockers.
   *
   * Ordered by role then talent so the refusal message reads in the same
   * order every time; a producer who fixes one and retries should see the
   * remaining list shrink from the top, not reshuffle.
   */
  findLiveBookings(
    projectId: string,
    statuses: readonly BookingStatus[],
  ): Promise<LiveBookingBlocker[]> {
    return this.prisma.booking.findMany({
      where: { role: { projectId }, status: { in: [...statuses] } },
      select: {
        id: true,
        status: true,
        role: { select: { id: true, title: true } },
        talent: { select: { id: true, displayName: true } },
      },
      orderBy: [{ role: { title: "asc" } }, { talent: { displayName: "asc" } }],
    });
  }

  /**
   * Wrap a project: CLOSED + closedAt, every still-open role closed.
   *
   * One transaction because the writes are one decision. A crash that
   * left the project CLOSED while its roles stayed open would keep the
   * casting call collecting applications for a project the producer has
   * already filed away.
   *
   * `autoClosedAt` is deliberately NOT set on the roles. That column is what
   * makes a closure reversible by `reopenAutoClosedRoles`, and a project the
   * producer wrapped by hand is not something a deadline extension should
   * resurrect.
   *
   * The caller re-checks blockers before calling; this re-asserts the same
   * predicate inside the transaction so a booking issued between the check
   * and the write cannot slip through. It returns the count so the caller
   * can abort rather than reporting a close that did not happen.
   *
   * UX phase B3b: the project write is guarded on CLOSABLE_PROJECT_WHERE.
   * Roles are still written first (the Role → Project order every role edit
   * takes), so a lost race throws to roll them back and answers `stale`.
   */
  async closeProject(
    projectId: string,
    closedAt: Date,
    liveStatuses: readonly BookingStatus[],
  ): Promise<CloseProjectResult> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const liveBookingCount = await tx.booking.count({
          where: { role: { projectId }, status: { in: [...liveStatuses] } },
        });
        if (liveBookingCount > 0) {
          return { raced: true, liveBookingCount } as const;
        }

        const rolesClosed = await tx.role.updateMany({
          where: { projectId, closedAt: null },
          data: { closedAt },
        });

        const closed = await tx.project.updateMany({
          where: { id: projectId, deletedAt: null, ...CLOSABLE_PROJECT_WHERE },
          data: { status: "CLOSED", closedAt, archivedAt: null },
        });
        if (closed.count === 0) throw new ProjectLeftClosableStates();

        const project = await tx.project.findUniqueOrThrow({
          where: { id: projectId },
          include: { roles: { orderBy: { createdAt: "asc" } } },
        });
        return {
          raced: false,
          project,
          rolesClosed: rolesClosed.count,
        } as const;
      });
    } catch (err) {
      if (err instanceof ProjectLeftClosableStates) {
        return { raced: false, stale: true };
      }
      throw err;
    }
  }

  /**
   * UX phase B3b: take a live project off the air, back to the producer's
   * drafts. PUBLISHED → DRAFT with `archivedAt`, roles unfrozen (editable
   * again) and otherwise untouched: an open role is open again on
   * re-publish. Refused in the transaction while a booking binds someone,
   * like closeProject, and guarded on PUBLISHED so a live edit, close or
   * second archive landing first is reported, not overwritten.
   */
  async archiveProject(
    projectId: string,
    archivedAt: Date,
    liveStatuses: readonly BookingStatus[],
  ): Promise<ArchiveProjectResult> {
    return this.prisma.$transaction(async (tx) => {
      const liveBookingCount = await tx.booking.count({
        where: { role: { projectId }, status: { in: [...liveStatuses] } },
      });
      if (liveBookingCount > 0) return { outcome: "LIVE_BOOKINGS" } as const;

      const archived = await tx.project.updateMany({
        where: { id: projectId, deletedAt: null, status: "PUBLISHED" },
        data: { status: "DRAFT", rolesFrozen: false, archivedAt },
      });
      if (archived.count === 0) return { outcome: "STALE" } as const;

      const project = await tx.project.findUniqueOrThrow({
        where: { id: projectId },
        include: { roles: { orderBy: { createdAt: "asc" } } },
      });
      return { outcome: "ARCHIVED", project } as const;
    });
  }

  // ===========================================================================
  // Dashboard stats (ON-SET Phase 9)
  // ===========================================================================

  /**
   * Every number the producer dashboard shows, for one project or for all of
   * them, in three bounded queries.
   *
   * One aggregate rather than per-project calls: the projects tab badges
   * every card and the dashboard tiles the same figures, and two code paths
   * computing "applied" is how a card that says 12 opens onto a screen that
   * says 11. Bounded by role count — a producer has tens of projects, so
   * `roleId IN (...)` stays a small list.
   *
   * Ownership is the caller's job; this filters on `producerId` itself so a
   * projectId belonging to someone else simply matches no roles.
   */
  async statsForProducer(
    producerId: string,
    liveStatuses: readonly ApplicationStatus[],
    // UX phase B6: some of the producer's projects (a team member's view of
    // them) instead of all of them.
    projectIds?: readonly string[],
  ): Promise<ProjectStatsRow[]> {
    const roles = await this.prisma.role.findMany({
      where: {
        project: {
          producerId,
          deletedAt: null,
          ...(projectIds ? { id: { in: [...projectIds] } } : {}),
        },
      },
      select: { id: true, title: true, projectId: true },
      orderBy: { createdAt: "asc" },
    });
    if (roles.length === 0) return [];
    const roleIds = roles.map((r) => r.id);
    const live = [...liveStatuses];

    const [byStatus, unseen] = await Promise.all([
      this.prisma.application.groupBy({
        by: ["roleId", "status"],
        where: {
          roleId: { in: roleIds },
          // Update 5: on hold (the talent deleted their account this week).
          heldAt: null,
          // Round 4 simplification 02: a booking with a talent who has
          // blocked the producer does not count as booked while the block
          // lasts (the application itself stays BOOKED and readable).
          NOT: {
            status: ApplicationStatuses.BOOKED,
            talent: { blockedProducers: { has: producerId } },
          },
        },
        _count: { _all: true },
      }),
      this.prisma.application.groupBy({
        by: ["roleId"],
        where: {
          roleId: { in: roleIds },
          producerSeenAt: null,
          status: { in: live },
          heldAt: null,
        },
        _count: { _all: true },
      }),
    ]);

    const statusCount = new Map<string, number>();
    for (const row of byStatus) {
      statusCount.set(`${row.roleId}:${row.status}`, row._count._all);
    }
    const unseenCount = new Map(unseen.map((r) => [r.roleId, r._count._all]));
    const at = (roleId: string, status: ApplicationStatus): number =>
      statusCount.get(`${roleId}:${status}`) ?? 0;

    const byProject = new Map<string, ProjectStatsRow>();
    for (const role of roles) {
      let project = byProject.get(role.projectId);
      if (!project) {
        project = {
          projectId: role.projectId,
          submitted: 0,
          shortlisted: 0,
          booked: 0,
          rejected: 0,
          newCount: 0,
          roles: [],
        };
        byProject.set(role.projectId, project);
      }
      // Partitioned, not overlapping: each application is counted once, under
      // exactly the folder it sits in. That is what lets a project's totals be
      // the sum of its roles' without double-counting.
      const submitted = at(role.id, ApplicationStatuses.SUBMITTED);
      const shortlisted = at(role.id, ApplicationStatuses.SHORTLISTED);
      const booked = at(role.id, ApplicationStatuses.BOOKED);
      // The "No" folder is one bucket on screen, so it is one number here.
      const rejected =
        at(role.id, ApplicationStatuses.REJECTED) +
        at(role.id, ApplicationStatuses.WITHDRAWN);
      const newCount = unseenCount.get(role.id) ?? 0;

      project.submitted += submitted;
      project.shortlisted += shortlisted;
      project.booked += booked;
      project.rejected += rejected;
      project.newCount += newCount;
      project.roles.push({
        roleId: role.id,
        title: role.title,
        submitted,
        shortlisted,
        booked,
        rejected,
        newCount,
        // Self-tape removed: a constant for builds that still read it.
        withTape: 0,
      });
    }
    return [...byProject.values()];
  }

  /**
   * Stamp every unseen application in scope. Idempotent — the
   * `producerSeenAt: null` predicate means a repeat marks nothing and the
   * original timestamps survive.
   */
  async markApplicationsSeen(
    producerId: string,
    projectId: string,
    seenAt: Date,
    roleId?: string,
  ): Promise<number> {
    const result = await this.prisma.application.updateMany({
      where: {
        producerSeenAt: null,
        ...(roleId ? { roleId } : {}),
        role: {
          projectId,
          // Re-asserted here rather than trusted from the caller: this is a
          // bulk write keyed on a client-supplied id.
          project: { producerId, deletedAt: null },
        },
      },
      data: { producerSeenAt: seenAt },
    });
    return result.count;
  }
}
