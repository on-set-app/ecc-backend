import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import { CRON_JOB_NAMES, CRON_LOCK_TTL } from "../../infra/cron/cron.constants";
import {
  type CronJob,
  type CronJobSource,
  CronLockService,
} from "../../infra/cron/cron-lock.service";

import {
  SAVED_SEARCH_DAILY_CRON,
  SAVED_SEARCH_INSTANT_CRON,
  type SweptFrequency,
} from "./saved-search.constants";

// =============================================================================
// SavedSearchCron (ON-SET 2, T-05) — the two saved-search alert sweeps.
// -----------------------------------------------------------------------------
//   saved-search-instant  every 15 minutes   INSTANT searches
//   saved-search-daily    07:00 UTC (09:00 Cairo)  DAILY searches
//
// Both run under the cron lock (in-process timers locally, Cloud Scheduler in
// production).
//
// ALERTS ARE OFF (2026-12-22): saved searches are being dropped in favour of
// saved roles, so nobody should get an alert for a search they can no longer
// see or delete. Both jobs stay registered, so Cloud Scheduler's calls still
// answer 204 instead of failing and retrying, but a sweep sends nothing and
// touches no data. SavedSearchAlertService and the stored searches are kept;
// turning alerts back on means calling alerts.sweep(frequency, now) here again
// (see git history). Removing the two jobs for good is an infra step
// (infra/modules/gcp/scheduler.tf) together with removing them here.
// =============================================================================
@Injectable()
export class SavedSearchCron implements CronJobSource {
  private readonly log = new Logger(SavedSearchCron.name);

  constructor(private readonly locks: CronLockService) {}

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

  /** Alerts are off: the sweep sends nothing and reads nothing (see header). */
  private sweep(frequency: SweptFrequency): Promise<void> {
    this.log.debug(`Saved-search ${frequency} sweep skipped: alerts are off`);
    return Promise.resolve();
  }
}
