import type { RedisService } from "./redis.service";

import { CronLockService, Locked, type HasCronLock } from "./cron-lock.service";

function makeRedis(setResult: "OK" | null | Error = "OK") {
  const client = {
    set: jest.fn(async (..._args: unknown[]) => {
      if (setResult instanceof Error) throw setResult;
      return setResult;
    }),
    eval: jest.fn().mockResolvedValue(1),
  };
  return {
    client,
    redis: { getClient: () => client } as unknown as RedisService,
  };
}

describe("CronLockService.runExclusive", () => {
  it("runs the job when the lock is free, then releases it with the same token", async () => {
    const { client, redis } = makeRedis("OK");
    const svc = new CronLockService(redis);
    const result = await svc.runExclusive("sweep", 1000, async () => 42);
    expect(result).toEqual({ ran: true, value: 42 });
    const [key, token, px, ttl, nx] = client.set.mock.calls[0] as unknown[];
    expect([key, px, ttl, nx]).toEqual(["cron:lock:sweep", "PX", 1000, "NX"]);
    expect(client.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      "cron:lock:sweep",
      token,
    );
  });

  it("skips the job when another instance holds the lock", async () => {
    const { client, redis } = makeRedis(null);
    const fn = jest.fn();
    await expect(
      new CronLockService(redis).runExclusive("sweep", 1000, fn),
    ).resolves.toEqual({
      ran: false,
    });
    expect(fn).not.toHaveBeenCalled();
    expect(client.eval).not.toHaveBeenCalled();
  });

  it("skips (fail-closed) when Redis cannot answer", async () => {
    const { redis } = makeRedis(new Error("ECONNREFUSED"));
    const fn = jest.fn();
    await expect(
      new CronLockService(redis).runExclusive("sweep", 1000, fn),
    ).resolves.toEqual({
      ran: false,
    });
    expect(fn).not.toHaveBeenCalled();
  });

  it("releases the lock even when the job throws", async () => {
    const { client, redis } = makeRedis("OK");
    await expect(
      new CronLockService(redis).runExclusive("sweep", 1000, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(client.eval).toHaveBeenCalledTimes(1);
  });
});

describe("@Locked", () => {
  class Job implements HasCronLock {
    calls = 0;
    constructor(readonly locks: CronLockService) {}
    @Locked("job", 500)
    async run(): Promise<void> {
      this.calls += 1;
    }
  }

  it("routes the handler through runExclusive", async () => {
    const { redis } = makeRedis("OK");
    const job = new Job(new CronLockService(redis));
    await job.run();
    expect(job.calls).toBe(1);
  });

  it("does not run the handler when the lock is taken", async () => {
    const { redis } = makeRedis(null);
    const job = new Job(new CronLockService(redis));
    await job.run();
    expect(job.calls).toBe(0);
  });

  it("fails loudly when the class forgot to inject the lock service", async () => {
    const job = Object.assign(Object.create(Job.prototype), {
      calls: 0,
    }) as Job;
    await expect(job.run()).rejects.toThrow("needs a CronLockService");
  });
});
