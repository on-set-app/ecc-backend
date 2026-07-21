import { Injectable, Logger } from '@nestjs/common';

import { RedisService } from './redis.service';

// =============================================================================
// CacheService — cache-aside over Redis, fail-open by design.
// -----------------------------------------------------------------------------
// Any Redis failure degrades to the loader (the source of truth), so a
// cache outage can never take a read path down — it only costs the DB
// hit we were trying to save. Writers must call `invalidate()` after
// mutating the underlying data; the TTL is the safety net for missed
// invalidations, not the primary consistency mechanism.
// =============================================================================

@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);

  constructor(private readonly redis: RedisService) {}

  async getOrSet<T>(
    key: string,
    ttlSeconds: number,
    loader: () => Promise<T>,
  ): Promise<T> {
    try {
      const hit = await this.redis.getClient().get(key);
      if (hit !== null) return JSON.parse(hit) as T;
    } catch (err) {
      this.logger.warn(`Cache read failed for ${key}: ${messageOf(err)}`);
    }

    const value = await loader();

    try {
      await this.redis
        .getClient()
        .set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (err) {
      this.logger.warn(`Cache write failed for ${key}: ${messageOf(err)}`);
    }
    return value;
  }

  async invalidate(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      await this.redis.getClient().del(...keys);
    } catch (err) {
      this.logger.warn(
        `Cache invalidation failed for ${keys.join(', ')}: ${messageOf(err)}`,
      );
    }
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
