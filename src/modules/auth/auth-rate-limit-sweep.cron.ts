import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import { CRON_JOB_NAMES, CRON_LOCK_TTL } from "../../infra/cron/cron.constants";
import {
  type CronJob,
  type CronJobSource,
  CronLockService,
} from "../../infra/cron/cron-lock.service";
import { PrismaService } from "../../infra/prisma/prisma.service";

import { deleteExpiredAccountCodes } from "./account-code/account-code.service";
import { deleteStaleAuthRateLimits } from "./auth-rate-limit";
import { deleteStalePasswordResetTokens } from "./password/reset-token";

/** Hourly, on a minute no other sweep uses. */
export const AUTH_RATE_LIMIT_SWEEP_CRON = "55 * * * *";

// =============================================================================
// AuthRateLimitSweepCron — deletes AuthRateLimit rows whose window is long
// over (round 4 set 2).
// -----------------------------------------------------------------------------
// The anonymous auth doors write one row per `<scope>:<subject>`, and nothing
// removed them: the email scopes keep every address anyone typed or probed,
// in plain text, for good. This sweep deletes a row once the longest window
// any scope uses has ended more than an hour ago (auth-rate-limit.ts), which
// changes no limit's answer. Idempotent, so a retried or skipped run is safe.
// Round 4: the same run deletes password reset tokens a day after they
// expired (reset-token.ts); the job keeps its name for Cloud Scheduler.
// UX phase B1: and expired account codes (account-code.service.ts).
// =============================================================================

@Injectable()
export class AuthRateLimitSweepCron implements CronJobSource {
  private readonly log = new Logger(AuthRateLimitSweepCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly locks: CronLockService,
  ) {}

  private readonly job: CronJob = {
    name: CRON_JOB_NAMES.AUTH_RATE_LIMIT_SWEEP,
    lockTtlMs: CRON_LOCK_TTL.hourly,
    sweep: () => this.sweep(),
  };

  cronJobs(): readonly CronJob[] {
    return [this.job];
  }

  @Cron(AUTH_RATE_LIMIT_SWEEP_CRON, {
    name: CRON_JOB_NAMES.AUTH_RATE_LIMIT_SWEEP,
  })
  async runSweep(): Promise<void> {
    await this.locks.runInProcess(this.job);
  }

  private async sweep(): Promise<void> {
    const now = new Date();
    const deleted = await deleteStaleAuthRateLimits(this.prisma, now);
    if (deleted > 0) {
      this.log.log(`Deleted ${deleted} lapsed auth rate-limit row(s)`);
    }
    const resets = await deleteStalePasswordResetTokens(this.prisma, now);
    if (resets > 0) {
      this.log.log(`Deleted ${resets} expired password reset token(s)`);
    }
    const codes = await deleteExpiredAccountCodes(this.prisma, now);
    if (codes > 0) {
      this.log.log(`Deleted ${codes} expired account code(s)`);
    }
  }
}
