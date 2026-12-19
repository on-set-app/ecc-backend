import { CRON_JOB_NAMES } from "../../infra/cron/cron.constants";
import type {
  CronJob,
  CronJobSource,
  CronLockService,
} from "../../infra/cron/cron-lock.service";

import { CronDispatcher } from "./cron-dispatcher.service";

function sourceFor(names: readonly string[], sweep = jest.fn()): CronJobSource {
  return {
    cronJobs: () =>
      names.map(
        (name) => ({ name, lockTtlMs: 1000, sweep }) as unknown as CronJob,
      ),
  };
}

const locks = {
  runExclusive: jest.fn(
    async (_n: string, _t: number, fn: () => Promise<unknown>) => ({
      ran: true,
      value: await fn(),
    }),
  ),
} as unknown as CronLockService & { runExclusive: jest.Mock };

describe("CronDispatcher", () => {
  const all = Object.values(CRON_JOB_NAMES);

  it("runs the named sweep under its lock and reports it ran", async () => {
    const sweep = jest.fn().mockResolvedValue(undefined);
    const dispatcher = new CronDispatcher(locks, [sourceFor(all, sweep)]);
    await expect(dispatcher.run("shoot-day")).resolves.toEqual({
      job: "shoot-day",
      ran: true,
    });
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(locks.runExclusive).toHaveBeenCalledWith(
      "shoot-day",
      1000,
      expect.any(Function),
    );
  });

  it("reports ran=false when another caller holds the lock", async () => {
    const busy = {
      runExclusive: jest.fn().mockResolvedValue({ ran: false }),
    } as unknown as CronLockService;
    const dispatcher = new CronDispatcher(busy, [sourceFor(all)]);
    await expect(dispatcher.run("booking-auto-complete")).resolves.toEqual({
      job: "booking-auto-complete",
      ran: false,
    });
  });

  it("refuses to start when a Cloud Scheduler job has no sweep", () => {
    expect(() => new CronDispatcher(locks, [sourceFor(all.slice(1))])).toThrow(
      all[0],
    );
  });

  it("refuses to start when two sweeps claim the same name", () => {
    expect(
      () =>
        new CronDispatcher(locks, [sourceFor(all), sourceFor(["shoot-day"])]),
    ).toThrow(/shoot-day/);
  });
});
