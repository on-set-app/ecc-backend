import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import { SCHEDULED_NOTIFICATION_BATCH_LIMIT } from "@shared";

import { CRON_JOB_NAMES, CRON_LOCK_TTL } from "../../infra/cron/cron.constants";
import {
  type CronJob,
  type CronJobSource,
  CronLockService,
} from "../../infra/cron/cron-lock.service";

import { ProducerVerificationService } from "./producer-verification.service";

/** Hourly at :25, a minute no other hourly job uses. */
export const PRODUCER_VERIFICATION_EXPIRY_CRON = "25 * * * *";

// =============================================================================
// ProducerVerificationExpiryCron (round 4 set 2) — ends producer approvals
// that have reached 12 months and sends the "expires soon" reminders.
// -----------------------------------------------------------------------------
// The badge itself is computed from the clock (summary, publish gate), so a
// late or skipped run never lets an expired producer publish. What this job
// adds is the bookkeeping: verified → false, the cycle's rows → EXPIRED and
// one notice. Each pass first dates approvals the previous revision granted
// during the rollout (verified, no end date). Expiry runs before reminders
// so a producer whose approval just ended never gets a reminder in the same
// pass.
//
// Both halves are idempotent (guarded writes on the profile), so a retried
// or doubled run sends nothing twice. Each half is bounded per tick; a
// backlog drains over the next hours.
// =============================================================================

@Injectable()
export class ProducerVerificationExpiryCron implements CronJobSource {
  private readonly log = new Logger(ProducerVerificationExpiryCron.name);

  constructor(
    private readonly producerVerification: ProducerVerificationService,
    private readonly locks: CronLockService,
  ) {}

  private readonly job: CronJob = {
    name: CRON_JOB_NAMES.PRODUCER_VERIFICATION_EXPIRY,
    lockTtlMs: CRON_LOCK_TTL.hourly,
    sweep: () => this.sweep(),
  };

  cronJobs(): readonly CronJob[] {
    return [this.job];
  }

  @Cron(PRODUCER_VERIFICATION_EXPIRY_CRON, {
    name: CRON_JOB_NAMES.PRODUCER_VERIFICATION_EXPIRY,
  })
  async runSweep(): Promise<void> {
    await this.locks.runInProcess(this.job);
  }

  /** Exposed for tests; the cron and the HTTP dispatcher both end up here. */
  async sweep(now: Date = new Date()): Promise<void> {
    // First, date any approval the previous revision granted during the
    // rollout (verified with no end), so it can expire like the rest.
    const dated = await this.producerVerification.normaliseUndatedApprovals();
    const expired = await this.producerVerification.sweepExpired(
      now,
      SCHEDULED_NOTIFICATION_BATCH_LIMIT,
    );
    const reminded = await this.producerVerification.sweepReminders(
      now,
      SCHEDULED_NOTIFICATION_BATCH_LIMIT,
    );
    if (dated > 0 || expired > 0 || reminded > 0) {
      this.log.log(
        `Producer verification: ${dated} dated, ${expired} expired, ${reminded} reminded`,
      );
    }
  }
}
