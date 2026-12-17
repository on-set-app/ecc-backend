import { SCHEDULED_NOTIFICATION_BATCH_LIMIT } from "@shared";

import type { CronLockService } from "../../infra/cron/cron-lock.service";

import { ProducerVerificationExpiryCron } from "./producer-verification-expiry.cron";
import type { ProducerVerificationService } from "./producer-verification.service";

// =============================================================================
// The expiry sweep's steps and their order. Each step is covered on its own
// in producer-verification.service.spec.ts and end to end in
// test/integration/producer-verification.spec.ts.
// =============================================================================

const NOW = new Date("2026-12-17T10:25:00.000Z");

function make() {
  const calls: string[] = [];
  const step =
    (name: string, result: number) =>
    async (..._args: unknown[]): Promise<number> => {
      calls.push(name);
      return result;
    };
  const service = {
    normaliseUndatedApprovals: jest.fn(step("dated", 0)),
    normaliseEntityTypes: jest.fn(step("retyped", 0)),
    grantCompletedSets: jest.fn(step("granted", 2)),
    sweepExpired: jest.fn(step("expired", 0)),
    expireStaleApprovals: jest.fn(step("stale", 0)),
    sweepReminders: jest.fn(step("reminded", 0)),
  };
  const cron = new ProducerVerificationExpiryCron(
    service as unknown as ProducerVerificationService,
    {} as CronLockService,
  );
  return { cron, service, calls };
}

describe("ProducerVerificationExpiryCron.sweep", () => {
  it("grants sets already complete after the entityType tidy-up and before the lapses", async () => {
    const { cron, service, calls } = make();
    const log = jest
      .spyOn(
        (cron as unknown as { log: { log: (m: string) => void } }).log,
        "log",
      )
      .mockImplementation(() => undefined);

    await cron.sweep(NOW);

    expect(calls).toEqual([
      "dated",
      "retyped",
      "granted",
      "expired",
      "stale",
      "reminded",
    ]);
    expect(service.grantCompletedSets).toHaveBeenCalledWith(
      NOW,
      SCHEDULED_NOTIFICATION_BATCH_LIMIT,
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining("2 granted"));
  });
});
