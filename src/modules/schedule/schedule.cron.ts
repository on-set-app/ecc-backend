import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import {
  CRON_LOCK_TTL,
  CronLockService,
  Locked,
} from "../../infra/redis/cron-lock.service";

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
// Failure mode throughout: log and swallow. Missing an hour beats crashing
// the scheduler and losing every subsequent sweep.
// =============================================================================

export const SHOOT_REMINDER_CRON = "5 * * * *";
export const SHOOT_DAY_CRON = "10 * * * *";
export const RATING_REMINDER_CRON = "15 * * * *";

@Injectable()
export class ScheduleCron {
  private readonly log = new Logger(ScheduleCron.name);

  constructor(
    private readonly schedule: ScheduleService,
    readonly locks: CronLockService,
  ) {}

  @Cron(SHOOT_REMINDER_CRON, { name: "shoot-reminder" })
  @Locked("shoot-reminder", CRON_LOCK_TTL.hourly)
  async runShootReminders(): Promise<void> {
    await this.run("Shoot reminder", (now, limit) =>
      this.schedule.sweepShootReminders(now, limit),
    );
  }

  @Cron(SHOOT_DAY_CRON, { name: "shoot-day" })
  @Locked("shoot-day", CRON_LOCK_TTL.hourly)
  async runShootDay(): Promise<void> {
    await this.run("Shoot-day notice", (now, limit) =>
      this.schedule.sweepShootDay(now, limit),
    );
  }

  @Cron(RATING_REMINDER_CRON, { name: "rating-reminder" })
  @Locked("rating-reminder", CRON_LOCK_TTL.hourly)
  async runRatingReminders(): Promise<void> {
    await this.run("Rating nudge", (now, limit) =>
      this.schedule.sweepRatingReminders(now, limit),
    );
  }

  private async run(
    label: string,
    sweep: (now: Date, limit: number) => Promise<number>,
  ): Promise<void> {
    try {
      const sent = await sweep(new Date(), SCHEDULED_NOTIFICATION_BATCH_LIMIT);
      if (sent > 0) this.log.log(`${label}: notified ${sent}`);
      if (sent === SCHEDULED_NOTIFICATION_BATCH_LIMIT) {
        // Say what was dropped. A silent cap reads as "everyone was told".
        this.log.warn(
          `${label} hit its batch limit (${SCHEDULED_NOTIFICATION_BATCH_LIMIT}) — ` +
            "more are due and will be picked up on the next tick",
        );
      }
    } catch (err) {
      this.log.error(`${label} sweep failed`, err as Error);
    }
  }
}
