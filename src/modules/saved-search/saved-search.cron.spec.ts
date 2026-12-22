import { CRON_JOB_NAMES } from "../../infra/cron/cron.constants";
import type { CronLockService } from "../../infra/cron/cron-lock.service";

import { SavedSearchCron } from "./saved-search.cron";

// 2026-12-22: saved-search alerts are off. Both jobs stay registered so Cloud
// Scheduler's calls still answer, and each sweep sends nothing. The data side
// (nothing notified, no cursor moved) is in test/integration/saved-searches.spec.ts.
describe("SavedSearchCron (alerts off)", () => {
  function makeCron() {
    const locks = {
      runInProcess: jest.fn(async (job: { sweep: () => Promise<void> }) => {
        await job.sweep();
      }),
    };
    const cron = new SavedSearchCron(locks as unknown as CronLockService);
    return { cron, locks };
  }

  it("keeps both jobs registered for Cloud Scheduler", () => {
    const { cron } = makeCron();
    expect(cron.cronJobs().map((job) => job.name)).toEqual([
      CRON_JOB_NAMES.SAVED_SEARCH_INSTANT,
      CRON_JOB_NAMES.SAVED_SEARCH_DAILY,
    ]);
  });

  it("finishes every sweep without sending anything", async () => {
    const { cron, locks } = makeCron();
    for (const job of cron.cronJobs()) {
      await expect(job.sweep()).resolves.toBeUndefined();
    }
    await cron.runInstantSweep();
    await cron.runDailySweep();
    expect(locks.runInProcess).toHaveBeenCalledTimes(2);
  });
});
