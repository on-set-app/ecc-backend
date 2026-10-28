import { Injectable } from "@nestjs/common";

import {
  blockedDayCommitments,
  detectConflicts,
  projectDayWindow,
  toPlatformDay,
  type Commitment,
  type ConflictInfo,
  type DetectConflictsOptions,
  type ShootMode,
} from "@shared";

import { AvailabilityRepository } from "./availability.repository";

// =============================================================================
// ConflictService — ON-SET Phase 8.
// -----------------------------------------------------------------------------
// Loads a talent's commitments and hands them to the pure checker in
// shared/scheduling/conflict.ts. All the maths lives there and is unit-tested
// without a database; this class only answers "what has this person already
// agreed to?".
//
// The load-once shape is the point. A discovery feed asks about twenty roles
// at once, and the hub asks about several invitations — fetching commitments
// per row would be an N+1 on the busiest read a talent makes. Callers load a
// `TalentSchedule` once and check every candidate against it in memory.
// =============================================================================

/**
 * A talent's commitments, loaded once and checked many times.
 *
 * Opaque by intention: callers pass it back to `check` rather than reaching
 * into it, so the shape can change without touching four modules.
 */
export interface TalentSchedule {
  readonly commitments: readonly Commitment[];
}

/**
 * What a check needs from a project. shootMode/shootDays are optional so a
 * caller that has not selected them degrades to the (wider) RANGE answer —
 * over-reporting, never a missed clash.
 */
export interface ConflictProject {
  readonly id?: string;
  readonly shootStart: Date | null;
  readonly shootEnd: Date | null;
  readonly shootMode?: ShootMode;
  readonly shootDays?: readonly string[];
}

/** An empty schedule — nothing to clash with, so everything reports NONE. */
export const EMPTY_SCHEDULE: TalentSchedule = { commitments: [] };

@Injectable()
export class ConflictService {
  constructor(private readonly repo: AvailabilityRepository) {}

  /**
   * Load everything the talent has already agreed to, from today onward.
   *
   * Past commitments are dropped: a shoot that already happened cannot clash
   * with one being offered now, and carrying years of history into an
   * in-memory scan on every feed read would make the cost grow with the
   * account's age rather than with its calendar.
   */
  async loadSchedule(
    talentId: string,
    now: Date = new Date(),
  ): Promise<TalentSchedule> {
    const today = toPlatformDay(now);
    const [bookings, blockedDays] = await Promise.all([
      this.repo.listAcceptedCommitments(talentId),
      this.repo.listDaysFrom(talentId, today),
    ]);

    const bookingCommitments: Commitment[] = [];
    for (const row of bookings) {
      const window = projectDayWindow(
        row.shootStart,
        row.shootEnd,
        row.shootMode,
        row.shootDays,
      );
      // A booking on a project with no shoot dates commits the talent to
      // nothing we can compare. It is silently absent rather than treated as
      // "any day" — see the UNKNOWN discussion in shared/scheduling.
      if (!window) continue;
      if (window.end < today) continue;
      bookingCommitments.push({
        kind: "BOOKING",
        bookingId: row.bookingId,
        projectId: row.projectId,
        projectTitle: row.projectTitle,
        start: window.start,
        end: window.end,
        ...(window.days ? { days: window.days } : {}),
      });
    }

    return {
      commitments: [
        ...bookingCommitments,
        ...blockedDayCommitments(blockedDays),
      ],
    };
  }

  /**
   * Check one project's window against a pre-loaded schedule.
   *
   * Returns UNKNOWN when the project has no `shootStart` — the caller must
   * not substitute a guess to obtain a cleaner-looking answer.
   */
  check(
    schedule: TalentSchedule,
    project: ConflictProject,
    options: DetectConflictsOptions = {},
  ): ConflictInfo {
    return detectConflicts(
      projectDayWindow(
        project.shootStart,
        project.shootEnd,
        project.shootMode,
        project.shootDays,
      ),
      schedule.commitments,
      // A project never conflicts with itself: a talent already booked on
      // this production knows they will be there.
      { excludeProjectId: options.excludeProjectId ?? project.id },
    );
  }

  /** Convenience for a single check — loads the schedule, then checks once. */
  async checkOne(
    talentId: string,
    project: ConflictProject,
    now: Date = new Date(),
  ): Promise<ConflictInfo> {
    const schedule = await this.loadSchedule(talentId, now);
    return this.check(schedule, project);
  }
}
