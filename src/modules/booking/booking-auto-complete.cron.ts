import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import { CRON_JOB_NAMES, CRON_LOCK_TTL } from "../../infra/cron/cron.constants";
import {
  type CronJob,
  type CronJobSource,
  CronLockService,
} from "../../infra/cron/cron-lock.service";

import {
  BOOKING_AUTO_COMPLETE_CRON,
  BOOKING_AUTO_COMPLETE_GRACE_DAYS,
} from "./booking.constants";
import { BookingService } from "./booking.service";

// =============================================================================
// BookingAutoCompleteCron — daily sweep that flips ACCEPTED bookings to
// COMPLETED once their project's shoot has wrapped + grace window passed.
// -----------------------------------------------------------------------------
// Why: ECC has no payment processing, so there's no "money cleared" event
// to anchor completion. Manual click-to-complete is unreliable in the wild
// — producers don't reliably remember to do it — and Credits/Productions
// panels only populate from COMPLETED bookings. This cron makes the data
// actually appear without human upkeep.
//
// Failure mode: per-booking errors are isolated inside the service so one
// bad row doesn't stall the sweep. The cron itself swallows any service-
// level error and logs it; we'd rather miss a day's sweep than crash the
// process. Called over HTTP (Cloud Scheduler), the error propagates instead
// so the job is retried and alerted on.
// =============================================================================

@Injectable()
export class BookingAutoCompleteCron implements CronJobSource {
  private readonly log = new Logger(BookingAutoCompleteCron.name);

  constructor(
    private readonly bookings: BookingService,
    private readonly locks: CronLockService,
  ) {}

  private readonly job: CronJob = {
    name: CRON_JOB_NAMES.BOOKING_AUTO_COMPLETE,
    lockTtlMs: CRON_LOCK_TTL.daily,
    sweep: () => this.sweep(),
  };

  cronJobs(): readonly CronJob[] {
    return [this.job];
  }

  @Cron(BOOKING_AUTO_COMPLETE_CRON, {
    name: CRON_JOB_NAMES.BOOKING_AUTO_COMPLETE,
  })
  async runDailySweep(): Promise<void> {
    await this.locks.runInProcess(this.job);
  }

  private async sweep(): Promise<void> {
    const { count, failed } = await this.bookings.autoCompleteEligibleBookings(
      BOOKING_AUTO_COMPLETE_GRACE_DAYS,
    );
    if (count > 0 || failed > 0) {
      this.log.log(
        `Auto-completed ${count} booking(s); ${failed} failed (grace=${BOOKING_AUTO_COMPLETE_GRACE_DAYS}d)`,
      );
    }
  }
}
