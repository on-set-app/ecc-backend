import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import { CRON_JOB_NAMES, CRON_LOCK_TTL } from "../../infra/cron/cron.constants";
import {
  type CronJob,
  type CronJobSource,
  CronLockService,
} from "../../infra/cron/cron-lock.service";

import { SavedSearchAlertService } from "./saved-search-alert.service";
import {
  SAVED_SEARCH_DAILY_CRON,
  SAVED_SEARCH_INSTANT_CRON,
  SAVED_SEARCH_SWEEP_BATCH_SIZE,
  SAVED_SEARCH_SWEEP_MAX_BATCHES,
  type SweptFrequency,
} from "./saved-search.constants";

// =============================================================================
// SavedSearchCron (ON-SET 2, T-05) — the two saved-search alert sweeps.
// -----------------------------------------------------------------------------
//   saved-search-instant  every 15 minutes   INSTANT searches
//   saved-search-daily    07:00 UTC (09:00 Cairo)  DAILY searches
//
// Both run under the cron lock (in-process timers locally, Cloud Scheduler in
// production). In-process, errors are logged and swallowed by the lock
// service; over HTTP they propagate so Cloud Scheduler retries, which the
// sweep is built to survive (see SavedSearchAlertService).
// =============================================================================
@Injectable()
export class SavedSearchCron implements CronJobSource {
  private readonly log = new Logger(SavedSearchCron.name);

  constructor(
    private readonly alerts: SavedSearchAlertService,
    private readonly locks: CronLockService,
  ) {}

  private readonly instantJob: CronJob = {
    name: CRON_JOB_NAMES.SAVED_SEARCH_INSTANT,
    lockTtlMs: CRON_LOCK_TTL.hourly,
    sweep: () => this.sweep("INSTANT"),
  };

  private readonly dailyJob: CronJob = {
    name: CRON_JOB_NAMES.SAVED_SEARCH_DAILY,
    lockTtlMs: CRON_LOCK_TTL.daily,
    sweep: () => this.sweep("DAILY"),
  };

  cronJobs(): readonly CronJob[] {
    return [this.instantJob, this.dailyJob];
  }

  @Cron(SAVED_SEARCH_INSTANT_CRON, {
    name: CRON_JOB_NAMES.SAVED_SEARCH_INSTANT,
  })
  async runInstantSweep(): Promise<void> {
    await this.locks.runInProcess(this.instantJob);
  }

  @Cron(SAVED_SEARCH_DAILY_CRON, { name: CRON_JOB_NAMES.SAVED_SEARCH_DAILY })
  async runDailySweep(): Promise<void> {
    await this.locks.runInProcess(this.dailyJob);
  }

  private async sweep(frequency: SweptFrequency): Promise<void> {
    const result = await this.alerts.sweep(frequency, new Date());
    if (result.notified > 0) {
      this.log.log(
        `Saved-search ${frequency} sweep: ${result.notified} alert(s) across ${result.swept} search(es)`,
      );
    }
    if (result.capped) {
      // Say what was left. A silent cap reads as "everyone was told".
      this.log.warn(
        `Saved-search ${frequency} sweep hit its cap ` +
          `(${SAVED_SEARCH_SWEEP_MAX_BATCHES} × ${SAVED_SEARCH_SWEEP_BATCH_SIZE}); ` +
          "the rest are still due and run on the next tick",
      );
    }
  }
}
