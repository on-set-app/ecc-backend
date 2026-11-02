import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import { CRON_JOB_NAMES, CRON_LOCK_TTL } from "../../infra/cron/cron.constants";
import {
  type CronJob,
  type CronJobSource,
  CronLockService,
} from "../../infra/cron/cron-lock.service";

import { DiscoveryService } from "./discovery.service";

/**
 * Hourly at :50, offset from the apply-deadline sweep at :35.
 *
 * The order matters and the gap is deliberate. The deadline sweep closes
 * roles whose deadline has already passed; this one reminds about roles
 * whose deadline is still ahead. Running the reminder after the closer, in
 * the same hour, means a role that just closed is already excluded by the
 * `closedAt: null` predicate rather than being reminded about seconds after
 * it died.
 */
export const SAVED_ROLE_DEADLINE_CRON = "50 * * * *";

/** Bounded like every other sweep — see ProjectDeadlineCron. */
export const SAVED_ROLE_REMINDER_BATCH_LIMIT = 500;

// =============================================================================
// SavedRoleDeadlineCron (ON-SET Phase 7) — reminds talents about saved calls
// entering their final 24 hours.
// -----------------------------------------------------------------------------
// A bookmark is a promise the user made to themselves. Letting a saved call
// close unnoticed is the single failure that makes the whole drafts feature
// feel pointless.
//
// Sent at most once per save (`SavedRole.deadlineNotifiedAt`). A talent who
// unsaves and re-saves gets a fresh row and therefore a fresh reminder,
// which is the right answer — they re-expressed the interest.
//
// Failure mode: in-process, errors are logged and swallowed; over HTTP they
// propagate so Cloud Scheduler retries and alerts.
// =============================================================================
@Injectable()
export class SavedRoleDeadlineCron implements CronJobSource {
  private readonly log = new Logger(SavedRoleDeadlineCron.name);

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly locks: CronLockService,
  ) {}

  private readonly job: CronJob = {
    name: CRON_JOB_NAMES.SAVED_ROLE_DEADLINE,
    lockTtlMs: CRON_LOCK_TTL.hourly,
    sweep: () => this.sweep(),
  };

  cronJobs(): readonly CronJob[] {
    return [this.job];
  }

  @Cron(SAVED_ROLE_DEADLINE_CRON, { name: CRON_JOB_NAMES.SAVED_ROLE_DEADLINE })
  async runHourlySweep(): Promise<void> {
    await this.locks.runInProcess(this.job);
  }

  private async sweep(): Promise<void> {
    const reminded = await this.discovery.sweepSavedRoleDeadlines(
      new Date(),
      SAVED_ROLE_REMINDER_BATCH_LIMIT,
    );
    if (reminded > 0) {
      this.log.log(`Reminded ${reminded} talent(s) about a closing saved call`);
    }
    if (reminded === SAVED_ROLE_REMINDER_BATCH_LIMIT) {
      // Say what was dropped. A silent cap reads as "everyone was told".
      this.log.warn(
        `Saved-call reminder hit its batch limit (${SAVED_ROLE_REMINDER_BATCH_LIMIT}) — ` +
          "more saves are due and will be reminded on the next tick",
      );
    }
  }
}
