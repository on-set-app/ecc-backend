import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import Redis, { type Redis as RedisClient } from "ioredis";

import { AppConfigService } from "../../config/config.service";

// =============================================================================
// RedisService — lazy, optional.
// -----------------------------------------------------------------------------
// Since the Cloud Run move nothing outside auth uses Redis, and the plan is
// for auth to stop too. So the API must boot without REDIS_URL and without a
// reachable Redis: the client is created (and connects) on first use, and
// using it without REDIS_URL fails that call, not the boot.
// =============================================================================

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: RedisClient | null = null;

  constructor(private readonly config: AppConfigService) {}

  isConfigured(): boolean {
    return this.config.redis.url !== undefined;
  }

  getClient(): RedisClient {
    if (this.client) return this.client;
    const url = this.config.redis.url;
    if (!url) {
      throw new Error("Redis is not configured (REDIS_URL is unset)");
    }
    const client = new Redis(url, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      // ioredis connects on the first command.
      lazyConnect: true,
    });
    client.on("error", (err: Error) =>
      this.logger.error(`Redis error: ${err.message}`),
    );
    this.client = client;
    return client;
  }

  async onModuleDestroy(): Promise<void> {
    this.client?.disconnect();
  }

  async ping(): Promise<boolean> {
    const pong = await this.getClient().ping();
    return pong === "PONG";
  }
}
