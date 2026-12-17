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
// one notice. Each pass first tidies what the previous revision writes
// during the rollout: approvals with no end date get dated, and an
// unverified profile gets the entityType its companyType verifies as. Then
// it grants producers whose approvals already meet the requirement but were
// never granted: since 2026-12-17 a producer needs only its national ID, and
// one approved while the old rule waited on more documents has no review
// left to trigger the grant (grantCompletedSets). After the lapses,
// approved required documents that stopped counting (decided over 90 days
// ago, no running approval rests on them) become EXPIRED, so the producer's
// list agrees with the summary. Expiry runs before reminders so
// a producer whose approval just ended never gets a reminder in the same
// pass.
//
// Every step is idempotent (guarded writes), so a retried or doubled run
// sends nothing twice. Each is bounded per tick except the dating (one
// statement); a backlog drains over the next hours.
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
    // ... and give an unverified profile the entityType its companyType
    // verifies as, where the previous revision left the default.
    const retyped = await this.producerVerification.normaliseEntityTypes(
      SCHEDULED_NOTIFICATION_BATCH_LIMIT,
      now,
    );
    // Then grant a producer whose approvals already meet the requirement
    // (the national ID only, since 2026-12-17) but never ran the grant. After
    // the entityType tidy-up, whose own bookkeeping may already grant some.
    const granted = await this.producerVerification.grantCompletedSets(
      now,
      SCHEDULED_NOTIFICATION_BATCH_LIMIT,
    );
    const expired = await this.producerVerification.sweepExpired(
      now,
      SCHEDULED_NOTIFICATION_BATCH_LIMIT,
    );
    // After the lapses (which close their own cycle's rows): approvals that
    // stopped counting toward anything.
    const stale = await this.producerVerification.expireStaleApprovals(
      now,
      SCHEDULED_NOTIFICATION_BATCH_LIMIT,
    );
    const reminded = await this.producerVerification.sweepReminders(
      now,
      SCHEDULED_NOTIFICATION_BATCH_LIMIT,
    );
    if (dated + retyped + granted + expired + stale + reminded > 0) {
      this.log.log(
        `Producer verification: ${dated} dated, ${retyped} retyped, ${granted} granted, ${expired} expired, ${stale} stale approvals closed, ${reminded} reminded`,
      );
    }
  }
}
