import { Inject, Injectable, Optional } from "@nestjs/common";

// =============================================================================
// CacheService — cache-aside in process memory.
// -----------------------------------------------------------------------------
// Replaced the Redis cache for the Cloud Run move (no Redis outside auth).
// Each instance has its own cache, so `invalidate()` only clears this
// instance: another instance can serve a value up to its TTL old. The TTLs
// in cache-keys.ts are set with that in mind (seconds, not minutes).
//
// Values are stored as JSON, exactly as the Redis cache did: a caller gets a
// fresh copy each read and cannot mutate the cached value, and Dates come
// back as strings, which the callers already expect.
// =============================================================================

/** DI token for the clock (tests pass a fake one). */
export const CACHE_CLOCK = Symbol("CACHE_CLOCK");
export const CACHE_MAX_ENTRIES = Symbol("CACHE_MAX_ENTRIES");

/** Enough for every active user's status and badges on one small instance. */
const DEFAULT_MAX_ENTRIES = 50_000;

interface Entry {
  readonly json: string;
  readonly expiresAt: number;
}

@Injectable()
export class CacheService {
  private readonly entries = new Map<string, Entry>();

  constructor(
    @Optional()
    @Inject(CACHE_CLOCK)
    private readonly now: () => number = Date.now,
    @Optional()
    @Inject(CACHE_MAX_ENTRIES)
    private readonly maxEntries: number = DEFAULT_MAX_ENTRIES,
  ) {}

  async getOrSet<T>(
    key: string,
    ttlSeconds: number,
    loader: () => Promise<T>,
  ): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > this.now()) {
      return JSON.parse(hit.json) as T;
    }
    const value = await loader();
    // JSON.stringify(undefined) is undefined: nothing cacheable.
    const json = JSON.stringify(value) as string | undefined;
    if (json !== undefined) this.store(key, json, ttlSeconds);
    return value;
  }

  async invalidate(...keys: string[]): Promise<void> {
    for (const key of keys) this.entries.delete(key);
  }

  private store(key: string, json: string, ttlSeconds: number): void {
    // Re-insert so Map order tracks recency of writes; evict the oldest.
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { json, expiresAt: this.now() + ttlSeconds * 1000 });
  }
}
