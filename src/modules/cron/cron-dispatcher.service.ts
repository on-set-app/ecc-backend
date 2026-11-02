import { Inject, Injectable } from "@nestjs/common";

import {
  CRON_JOB_NAMES,
  type CronJobName,
} from "../../infra/cron/cron.constants";
import {
  type CronJob,
  type CronJobSource,
  CronLockService,
} from "../../infra/cron/cron-lock.service";

import { CRON_JOB_SOURCES } from "./cron.tokens";

export interface CronRunResult {
  readonly job: CronJobName;
  /** False when another caller held the lock and this call did nothing. */
  readonly ran: boolean;
}

// =============================================================================
// CronDispatcher — maps a Cloud Scheduler job name to its sweep.
// -----------------------------------------------------------------------------
// Built from every CronJobSource at boot, and refuses to boot unless the set
// of sweeps is exactly CRON_JOB_NAMES: a Scheduler job with no sweep would
// fail every hour, and a sweep with no job would silently never run.
// =============================================================================
@Injectable()
export class CronDispatcher {
  private readonly jobs: ReadonlyMap<CronJobName, CronJob>;

  constructor(
    private readonly locks: CronLockService,
    @Inject(CRON_JOB_SOURCES) sources: readonly CronJobSource[],
  ) {
    this.jobs = indexJobs(sources.flatMap((s) => s.cronJobs()));
  }

  /** Runs one pass under the job's lock. Sweep errors propagate (→ 5xx). */
  async run(name: CronJobName): Promise<CronRunResult> {
    const job = this.jobs.get(name);
    if (!job) throw new Error(`No sweep registered for ${name}`);
    const result = await this.locks.runExclusive(job.name, job.lockTtlMs, () =>
      job.sweep(),
    );
    return { job: name, ran: result.ran };
  }
}

function indexJobs(
  jobs: readonly CronJob[],
): ReadonlyMap<CronJobName, CronJob> {
  const byName = new Map<CronJobName, CronJob>();
  for (const job of jobs) {
    if (byName.has(job.name)) {
      throw new Error(`Two sweeps registered for cron job ${job.name}`);
    }
    byName.set(job.name, job);
  }
  const missing = Object.values(CRON_JOB_NAMES).filter((n) => !byName.has(n));
  if (missing.length > 0) {
    throw new Error(
      `No sweep registered for cron job(s): ${missing.join(", ")}`,
    );
  }
  return byName;
}
