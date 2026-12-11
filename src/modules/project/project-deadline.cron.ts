import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import { CRON_JOB_NAMES, CRON_LOCK_TTL } from "../../infra/cron/cron.constants";
import {
  type CronJob,
  type CronJobSource,
  CronLockService,
} from "../../infra/cron/cron-lock.service";

import { ProjectService } from "./project.service";

/**
 * Hourly, not daily.
 *
 * "Applications close today" that keeps accepting applications for another
 * 23 hours is a lie to every talent who respected the deadline and to every
 * producer who set one. An hour is the coarsest granularity where the
 * promise still reads as true.
 *
 * Offset to :35 so it does not contend with the other sweeps (tape
 * retention, verification retention, booking auto-complete) on the hour.
 */
export const PROJECT_DEADLINE_CRON = "35 * * * *";

/**
 * Bounded like every other sweep in this codebase. An unbounded UPDATE
 * holds row locks across an arbitrarily large set; 500 roles an hour clears
 * any realistic backlog within a couple of passes and the next tick picks
 * up whatever is left.
 */
export const DEADLINE_AUTOCLOSE_BATCH_LIMIT = 500;

// =============================================================================
// ProjectDeadlineCron (ON-SET Phase 7) — closes roles whose apply deadline
// has passed.
//
// Production round 4 (G): the deadline is a Cairo calendar day. A role stays
// open through its whole deadline day and closes in the first run after that
// day ends (00:35 Cairo) — never at the T00:00Z instant the day is stored at,
// which would close a "deadline today" call the hour it went live. The rule
// lives in shared/scheduling/apply-deadline.ts, shared with the feed, the
// apply gate and the deadline validation on write.
// -----------------------------------------------------------------------------
// This is the first thing in this codebase's history to write
// `Role.closedAt` — until Phase 7 the column was read (application.service
// rejects applications to closed roles) but never written. That makes the
// blast radius worth naming: a bug here closes real casting calls.
//
// Two things bound it. Every closure is stamped with `autoClosedAt`, so
// POST /projects/:id/reopen-applications can bring back exactly the rows
// this cron touched and nothing else. And the sweep is idempotent —
// `closedAt: null` in the predicate means a second run in the same hour
// matches nothing.
//
// Failure mode: in-process, errors are logged and swallowed (missing an hour
// beats crashing the process; the next tick catches up). Over HTTP they
// propagate so Cloud Scheduler retries and alerts.
// =============================================================================
@Injectable()
export class ProjectDeadlineCron implements CronJobSource {
  private readonly log = new Logger(ProjectDeadlineCron.name);

  constructor(
    private readonly projects: ProjectService,
    private readonly locks: CronLockService,
  ) {}

  private readonly job: CronJob = {
    name: CRON_JOB_NAMES.PROJECT_APPLY_DEADLINE,
    lockTtlMs: CRON_LOCK_TTL.hourly,
    sweep: () => this.sweep(),
  };

  cronJobs(): readonly CronJob[] {
    return [this.job];
  }

  @Cron(PROJECT_DEADLINE_CRON, { name: CRON_JOB_NAMES.PROJECT_APPLY_DEADLINE })
  async runHourlySweep(): Promise<void> {
    await this.locks.runInProcess(this.job);
  }

  private async sweep(): Promise<void> {
    const closed = await this.projects.closeRolesPastDeadline(
      new Date(),
      DEADLINE_AUTOCLOSE_BATCH_LIMIT,
    );
    if (closed > 0) {
      this.log.log(`Auto-closed ${closed} role(s) past their apply deadline`);
    }
    if (closed === DEADLINE_AUTOCLOSE_BATCH_LIMIT) {
      // The batch filled, so there is more waiting. Say so rather than
      // letting a silent cap read as "everything is caught up".
      this.log.warn(
        `Deadline sweep hit its batch limit (${DEADLINE_AUTOCLOSE_BATCH_LIMIT}) — ` +
          "more roles remain past deadline and will close on the next tick",
      );
    }
  }
}
