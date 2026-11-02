import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import {
  CRON_LOCK_TTL,
  CronLockService,
  Locked,
} from "../../infra/redis/cron-lock.service";

import { VerificationService } from "./verification.service";

/** Hourly, offset off the hour so it never collides with the daily sweeps. */
export const VERIFICATION_RETENTION_CRON = "20 * * * *";

// =============================================================================
// VerificationRetentionCron — destroys identity documents once a human has
// decided on them.
// -----------------------------------------------------------------------------
// Why hourly rather than daily like the tape sweep: a national ID has no
// remaining purpose the moment the verdict is recorded. The tape sweep waits
// 30 days because a producer may still be casting; there is no equivalent
// reason to hold an identity document for even one more night.
//
// What survives: status, kind, reviewer, reference number, timestamps and the
// rejection reason. What is destroyed: the image. That is the whole point —
// keep the verdict, not the document.
//
// This is also the trade the user accepted when choosing delete-on-decision:
// once the object is gone, a disputed rejection cannot be re-reviewed against
// the original. It makes the rejection reason load-bearing.
// =============================================================================

@Injectable()
export class VerificationRetentionCron {
  private readonly log = new Logger(VerificationRetentionCron.name);

  constructor(
    private readonly verifications: VerificationService,
    readonly locks: CronLockService,
  ) {}

  @Cron(VERIFICATION_RETENTION_CRON, { name: "verification-retention" })
  @Locked("verification-retention", CRON_LOCK_TTL.hourly)
  async runSweep(): Promise<void> {
    try {
      const swept = await this.verifications.sweepDecidedDocuments();
      if (swept > 0) {
        this.log.log(
          `Destroyed the stored document of ${swept} verification(s)`,
        );
      }
    } catch (err) {
      // Missing an hour beats crashing the process — the next run picks up
      // exactly the same rows, since nothing is stamped until it succeeds.
      this.log.error("Verification retention sweep failed", err as Error);
    }
  }
}
