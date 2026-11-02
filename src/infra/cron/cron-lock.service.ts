import { Injectable, Logger } from "@nestjs/common";

import { PrismaService } from "../prisma/prisma.service";

import type { CronJobName } from "./cron.constants";

// =============================================================================
// CronLockService — one caller runs a sweep, every other caller skips it.
// -----------------------------------------------------------------------------
// Two things can fire the same sweep at once: Cloud Scheduler is at-least-once
// (a retry can overlap a slow first attempt), and in local development every
// API process runs its own timers. A Postgres transaction-scoped advisory lock
// (`pg_try_advisory_xact_lock`) makes the first caller the only one that works.
//
// Transaction-scoped, not session-scoped, because the runtime connects through
// a transaction-mode pooler: a session lock would stay on whichever server
// connection the pooler handed out and leak to the next client. The lock is
// released when the transaction ends, and the transaction's timeout (the lock
// TTL) is the backstop for a holder that hangs.
//
// The sweeps themselves are idempotent (each selects rows that are still due
// and stamps them), so the lock prevents duplicate work, not corruption.
// =============================================================================

/** First key of the two-key advisory lock: keeps cron locks in their own space. */
const CRON_LOCK_NAMESPACE = 7_301;

/** How long to wait for a pooled connection before giving up on this tick. */
const LOCK_CONNECTION_WAIT_MS = 10_000;

export type LockedRunResult<T> = { ran: true; value: T } | { ran: false };

/** A sweep the scheduler (in-process or Cloud Scheduler) can run by name. */
export interface CronJob {
  readonly name: CronJobName;
  readonly lockTtlMs: number;
  /** Runs one pass. Throws on failure, so an HTTP caller can answer 5xx. */
  sweep(): Promise<void>;
}

/** A provider that owns one or more cron jobs. */
export interface CronJobSource {
  cronJobs(): readonly CronJob[];
}

@Injectable()
export class CronLockService {
  private readonly logger = new Logger(CronLockService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Runs `fn` under the lock, or skips. Errors (lock or job) propagate. */
  async runExclusive<T>(
    name: string,
    ttlMs: number,
    fn: () => Promise<T>,
  ): Promise<LockedRunResult<T>> {
    return this.prisma.$transaction(
      async (tx): Promise<LockedRunResult<T>> => {
        const rows = await tx.$queryRaw<Array<{ locked: boolean }>>`
          SELECT pg_try_advisory_xact_lock(${CRON_LOCK_NAMESPACE}::int, hashtext(${name})) AS locked`;
        if (!rows[0]?.locked) {
          this.logger.debug(`Skipping ${name}: another caller holds the lock`);
          return { ran: false };
        }
        return { ran: true, value: await fn() };
      },
      { maxWait: LOCK_CONNECTION_WAIT_MS, timeout: ttlMs },
    );
  }

  /**
   * The in-process (@Cron timer) entry point: never throws. A failed tick is
   * logged and the next one catches up; a crashed scheduler would lose every
   * later tick. Fail-closed on lock errors: a skipped sweep is cheaper than a
   * duplicated one.
   */
  async runInProcess(job: CronJob): Promise<void> {
    try {
      await this.runExclusive(job.name, job.lockTtlMs, () => job.sweep());
    } catch (err) {
      this.logger.error(`Cron ${job.name} failed: ${messageOf(err)}`);
    }
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
