import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import {
  CRON_LOCK_TTL,
  CronLockService,
  Locked,
} from "../../infra/redis/cron-lock.service";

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
// stubborn object can't stall the sweep. The cron swallows service-level
// errors and logs them; missing a night beats crashing the process.
// =============================================================================

@Injectable()
export class TapeRetentionCron {
  private readonly log = new Logger(TapeRetentionCron.name);

  constructor(
    private readonly tapes: TapeService,
    readonly locks: CronLockService,
  ) {}

  @Cron(TAPE_RETENTION_CRON, { name: "tape-retention" })
  @Locked("tape-retention", CRON_LOCK_TTL.daily)
  async runDailySweep(): Promise<void> {
    try {
      const { expired, deleteFailures } = await this.tapes.sweepExpiredTapes(
        TAPE_RETENTION_BATCH_LIMIT,
      );
      if (expired > 0 || deleteFailures > 0) {
        this.log.log(
          `Expired ${expired} tape(s); ${deleteFailures} object delete(s) failed ` +
            `(retention=${TAPE_RETENTION_DAYS}d)`,
        );
      }
    } catch (err) {
      this.log.error("Tape retention sweep failed", err as Error);
    }
  }
}
