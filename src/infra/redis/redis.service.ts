import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import Redis, { type Redis as RedisClient } from "ioredis";

import { AppConfigService } from "../../config/config.service";

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: RedisClient;

  constructor(config: AppConfigService) {
    this.client = new Redis(config.redis.url, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      lazyConnect: true,
    });

    this.client.on("error", (err) =>
      this.logger.error(`Redis error: ${err.message}`),
    );
  }

  async onModuleInit(): Promise<void> {
    await this.client.connect();
    this.logger.log("Redis connected");
  }

  async onModuleDestroy(): Promise<void> {
    this.client.disconnect();
  }

  getClient(): RedisClient {
    return this.client;
  }

  async ping(): Promise<boolean> {
    const pong = await this.client.ping();
    return pong === "PONG";
  }
}
