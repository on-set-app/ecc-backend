import { Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";

import { RedisService } from "./redis.service";

// =============================================================================
// CronLockService — one instance runs a sweep, the others skip it.
// -----------------------------------------------------------------------------
// Every @Cron job runs inside the API process, so two API instances would
// fire every job twice: duplicate notifications, duplicate retention passes.
// A Redis SET NX PX lock per job name makes the first instance to arrive the
// only one that works this tick. The lock is released by a compare-and-delete
// (only the holder's token deletes it), and the TTL is the backstop for a
// crashed holder.
//
// Fail-closed: if Redis cannot answer, the tick is skipped and logged. Redis
// is a hard dependency of the API, /v1/health/ready already reports it, and
// a skipped sweep is cheaper than a duplicated one.
// =============================================================================

const LOCK_KEY_PREFIX = "cron:lock:";

/** Lock lifetimes: a backstop for a crashed holder, so generous but bounded. */
export const CRON_LOCK_TTL = {
  hourly: 15 * 60_000,
  daily: 30 * 60_000,
} as const;

const RELEASE_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

export type LockedRunResult<T> = { ran: true; value: T } | { ran: false };

@Injectable()
export class CronLockService {
  private readonly logger = new Logger(CronLockService.name);

  constructor(private readonly redis: RedisService) {}

  async runExclusive<T>(
    name: string,
    ttlMs: number,
    fn: () => Promise<T>,
  ): Promise<LockedRunResult<T>> {
    const key = LOCK_KEY_PREFIX + name;
    const token = randomUUID();
    let acquired: string | null;
    try {
      acquired = await this.redis
        .getClient()
        .set(key, token, "PX", ttlMs, "NX");
    } catch (err) {
      this.logger.warn(
        `Skipping ${name}: lock unavailable (${messageOf(err)})`,
      );
      return { ran: false };
    }
    if (acquired !== "OK") {
      this.logger.debug(`Skipping ${name}: another instance holds the lock`);
      return { ran: false };
    }
    try {
      return { ran: true, value: await fn() };
    } finally {
      try {
        await this.redis.getClient().eval(RELEASE_SCRIPT, 1, key, token);
      } catch (err) {
        // The TTL will clear it; log so a stuck lock is explainable.
        this.logger.warn(`Could not release ${name}: ${messageOf(err)}`);
      }
    }
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A class with a CronLockService at `locks` — what @Locked expects. */
export interface HasCronLock {
  readonly locks: CronLockService;
}

/**
 * Wrap a @Cron handler so only one instance runs it per tick. Place it
 * BELOW @Cron so the scheduler registers the wrapped method:
 *
 *   @Cron(EVERY_HOUR, { name: "my-sweep" })
 *   @Locked("my-sweep", 15 * 60_000)
 *   async run(): Promise<void> { … }
 */
export function Locked(
  name: string,
  ttlMs: number,
): (
  target: object,
  propertyKey: string | symbol,
  descriptor: PropertyDescriptor,
) => void {
  return (_target, propertyKey, descriptor) => {
    const original = descriptor.value as (
      ...args: unknown[]
    ) => Promise<unknown>;
    descriptor.value = async function (this: HasCronLock, ...args: unknown[]) {
      if (!this.locks || typeof this.locks.runExclusive !== "function") {
        throw new Error(
          `@Locked(${name}) on ${String(propertyKey)} needs a CronLockService injected as \`locks\``,
        );
      }
      await this.locks.runExclusive(name, ttlMs, () =>
        original.apply(this, args),
      );
    };
  };
}
