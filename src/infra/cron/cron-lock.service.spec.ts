import type { PrismaService } from "../prisma/prisma.service";

import { CronLockService, type CronJob } from "./cron-lock.service";

type QueryRaw = jest.Mock<Promise<Array<{ locked: boolean }>>, unknown[]>;

function makePrisma(locked: boolean | Error = true) {
  const queryRaw: QueryRaw = jest.fn(async () => {
    if (locked instanceof Error) throw locked;
    return [{ locked }];
  });
  const transaction = jest.fn(
    async (fn: (tx: unknown) => Promise<unknown>, _opts?: unknown) =>
      fn({ $queryRaw: queryRaw }),
  );
  return {
    queryRaw,
    transaction,
    prisma: { $transaction: transaction } as unknown as PrismaService,
  };
}

function job(sweep: () => Promise<void>): CronJob {
  return { name: "shoot-day", lockTtlMs: 1000, sweep };
}

describe("CronLockService.runExclusive", () => {
  it("runs the job inside one transaction that holds the advisory lock", async () => {
    const { prisma, queryRaw, transaction } = makePrisma(true);
    const result = await new CronLockService(prisma).runExclusive(
      "sweep",
      1000,
      async () => 42,
    );
    expect(result).toEqual({ ran: true, value: 42 });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    // The lock lives exactly as long as the transaction; the TTL bounds it.
    expect(transaction.mock.calls[0][1]).toMatchObject({ timeout: 1000 });
  });

  it("skips the job when another instance holds the lock", async () => {
    const { prisma } = makePrisma(false);
    const fn = jest.fn();
    await expect(
      new CronLockService(prisma).runExclusive("sweep", 1000, fn),
    ).resolves.toEqual({ ran: false });
    expect(fn).not.toHaveBeenCalled();
  });

  it("propagates a job failure so an HTTP caller sees a 5xx", async () => {
    const { prisma } = makePrisma(true);
    await expect(
      new CronLockService(prisma).runExclusive("sweep", 1000, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });
});

describe("CronLockService.runInProcess", () => {
  it("runs the sweep under the lock", async () => {
    const { prisma } = makePrisma(true);
    const sweep = jest.fn().mockResolvedValue(undefined);
    await new CronLockService(prisma).runInProcess(job(sweep));
    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it("swallows a failing sweep: a timer must never crash the process", async () => {
    const { prisma } = makePrisma(true);
    await expect(
      new CronLockService(prisma).runInProcess(
        job(async () => {
          throw new Error("boom");
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("skips (fail-closed) when the database cannot answer", async () => {
    const { prisma } = makePrisma(new Error("ECONNREFUSED"));
    const sweep = jest.fn();
    await expect(
      new CronLockService(prisma).runInProcess(job(sweep)),
    ).resolves.toBeUndefined();
    expect(sweep).not.toHaveBeenCalled();
  });
});
