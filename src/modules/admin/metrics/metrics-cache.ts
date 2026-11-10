import { Injectable } from "@nestjs/common";

/** How long a computed metrics response is served to every admin. */
export const METRICS_CACHE_TTL_MS = 10_000;

interface Entry {
  readonly value: Promise<unknown>;
  /** Infinity while in flight; settled time + TTL once resolved. */
  readonly expiresAt: number;
}

/**
 * Tiny get-or-compute TTL cache for the polled metrics (queues, first page
 * of activity), whose responses are the same for every admin. Concurrent
 * callers share one in-flight computation; failures are not cached.
 *
 * Per process: with one API instance today every tab shares it. Several
 * instances would each keep their own copy (still ≤ one computation per
 * key per TTL per instance). Keys are a small fixed set, so entries are
 * replaced rather than evicted.
 */
@Injectable()
export class MetricsCache {
  private readonly entries = new Map<string, Entry>();

  getOrCompute<T>(key: string, compute: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value as Promise<T>;

    const value = compute();
    this.entries.set(key, { value, expiresAt: Number.POSITIVE_INFINITY });
    value.then(
      () => this.settle(key, value, Date.now() + METRICS_CACHE_TTL_MS),
      () => this.settle(key, value, null),
    );
    return value;
  }

  /**
   * Drop everything (the cache only ever holds the polled queues and first
   * activity pages). An in-flight computation that settles afterwards is not
   * re-cached: settle() only replaces the entry it started.
   */
  clear(): void {
    this.entries.clear();
  }

  /** Swap in the settled entry, unless a newer computation replaced it. */
  private settle(
    key: string,
    value: Promise<unknown>,
    expiresAt: number | null,
  ): void {
    if (this.entries.get(key)?.value !== value) return;
    if (expiresAt === null) {
      this.entries.delete(key);
      return;
    }
    this.entries.set(key, { value, expiresAt });
  }
}
