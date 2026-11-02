import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import {
  CRON_JOB_NAMES,
  CRON_LOCK_TTL,
  type CronJobName,
} from "../../infra/cron/cron.constants";
import {
  type CronJob,
  type CronJobSource,
  CronLockService,
} from "../../infra/cron/cron-lock.service";

import { SCHEDULED_NOTIFICATION_BATCH_LIMIT } from "@shared";

import { ScheduleService } from "./schedule.service";

// =============================================================================
// ScheduleCron (ON-SET Phase 8) — the three scheduled notification sweeps.
// -----------------------------------------------------------------------------
// Minute offsets, not a shared slot. The existing sweeps already occupy :20
// (verification/tape retention), :35 (apply-deadline close) and :50 (saved-call
// reminder); these take :05, :10 and :15 so no two sweeps contend for the
// same connection burst, and a slow one cannot delay an unrelated one.
//
// The shoot-day notification runs hourly rather than once each morning. A
// once-daily job has to pick an hour, and any hour it picks is the middle of
// the night for some shoot and too late for another; hourly means the row is
// picked up within an hour of the platform day beginning, and the stamp
// guarantees exactly one send regardless of how many times it runs.
//
// Failure mode: in-process, log and swallow (missing an hour beats crashing
// the scheduler and losing every subsequent sweep). Over HTTP the error
// propagates so Cloud Scheduler retries and alerts.
// =============================================================================

export const SHOOT_REMINDER_CRON = "5 * * * *";
export const SHOOT_DAY_CRON = "10 * * * *";
export const RATING_REMINDER_CRON = "15 * * * *";

@Injectable()
export class ScheduleCron implements CronJobSource {
  private readonly log = new Logger(ScheduleCron.name);

  constructor(
    private readonly schedule: ScheduleService,
    private readonly locks: CronLockService,
  ) {}

  private readonly shootReminder = this.job(
    CRON_JOB_NAMES.SHOOT_REMINDER,
    "Shoot reminder",
    (now, limit) => this.schedule.sweepShootReminders(now, limit),
  );
  private readonly shootDay = this.job(
    CRON_JOB_NAMES.SHOOT_DAY,
    "Shoot-day notice",
    (now, limit) => this.schedule.sweepShootDay(now, limit),
  );
  private readonly ratingReminder = this.job(
    CRON_JOB_NAMES.RATING_REMINDER,
    "Rating nudge",
    (now, limit) => this.schedule.sweepRatingReminders(now, limit),
  );

  cronJobs(): readonly CronJob[] {
    return [this.shootReminder, this.shootDay, this.ratingReminder];
  }

  @Cron(SHOOT_REMINDER_CRON, { name: CRON_JOB_NAMES.SHOOT_REMINDER })
  async runShootReminders(): Promise<void> {
    await this.locks.runInProcess(this.shootReminder);
  }

  @Cron(SHOOT_DAY_CRON, { name: CRON_JOB_NAMES.SHOOT_DAY })
  async runShootDay(): Promise<void> {
    await this.locks.runInProcess(this.shootDay);
  }

  @Cron(RATING_REMINDER_CRON, { name: CRON_JOB_NAMES.RATING_REMINDER })
  async runRatingReminders(): Promise<void> {
    await this.locks.runInProcess(this.ratingReminder);
  }

  private job(
    name: CronJobName,
    label: string,
    sweep: (now: Date, limit: number) => Promise<number>,
  ): CronJob {
    return {
      name,
      lockTtlMs: CRON_LOCK_TTL.hourly,
      sweep: async () => {
        const sent = await sweep(
          new Date(),
          SCHEDULED_NOTIFICATION_BATCH_LIMIT,
        );
        if (sent > 0) this.log.log(`${label}: notified ${sent}`);
        if (sent === SCHEDULED_NOTIFICATION_BATCH_LIMIT) {
          // Say what was dropped. A silent cap reads as "everyone was told".
          this.log.warn(
            `${label} hit its batch limit (${SCHEDULED_NOTIFICATION_BATCH_LIMIT}) — ` +
              "more are due and will be picked up on the next tick",
          );
        }
      },
    };
  }
}
