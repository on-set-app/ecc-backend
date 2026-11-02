import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import { CRON_JOB_NAMES, CRON_LOCK_TTL } from "../../infra/cron/cron.constants";
import {
  type CronJob,
  type CronJobSource,
  CronLockService,
} from "../../infra/cron/cron-lock.service";

import { TAPE_RETENTION_DAYS } from "@shared";

import {
  TapeService,
  TAPE_RETENTION_BATCH_LIMIT,
  TAPE_RETENTION_CRON,
} from "./tape.service";

// =============================================================================
// TapeRetentionCron — daily sweep that deletes the media of self-tapes
// submitted more than TAPE_RETENTION_DAYS ago.
// -----------------------------------------------------------------------------
// Why: an audition tape is personal data a talent handed over for one
// specific casting decision. Keeping it indefinitely is not something they
// agreed to, and under PDPL 151/2020 "we never got round to deleting it" is
// not a lawful basis. Retention has to be automatic, because a manual
// cleanup nobody owns is the same as no cleanup.
//
// Scope note: the TapeRequest ROW survives — status, timestamps and the
// slate stay readable so both sides' history still makes sense. Only the
// video and its poster are destroyed.
//
// Failure mode: per-row errors are isolated inside the service so one
// stubborn object can't stall the sweep. In-process, the cron swallows
// service-level errors and logs them (missing a night beats crashing the
// process); over HTTP they propagate so Cloud Scheduler retries and alerts.
// =============================================================================

@Injectable()
export class TapeRetentionCron implements CronJobSource {
  private readonly log = new Logger(TapeRetentionCron.name);

  constructor(
    private readonly tapes: TapeService,
    private readonly locks: CronLockService,
  ) {}

  private readonly job: CronJob = {
    name: CRON_JOB_NAMES.TAPE_RETENTION,
    lockTtlMs: CRON_LOCK_TTL.daily,
    sweep: () => this.sweep(),
  };

  cronJobs(): readonly CronJob[] {
    return [this.job];
  }

  @Cron(TAPE_RETENTION_CRON, { name: CRON_JOB_NAMES.TAPE_RETENTION })
  async runDailySweep(): Promise<void> {
    await this.locks.runInProcess(this.job);
  }

  private async sweep(): Promise<void> {
    const { expired, deleteFailures } = await this.tapes.sweepExpiredTapes(
      TAPE_RETENTION_BATCH_LIMIT,
    );
    if (expired > 0 || deleteFailures > 0) {
      this.log.log(
        `Expired ${expired} tape(s); ${deleteFailures} object delete(s) failed ` +
          `(retention=${TAPE_RETENTION_DAYS}d)`,
      );
    }
  }
}
