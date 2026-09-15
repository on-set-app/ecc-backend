import { Global, Module } from "@nestjs/common";

import { CacheService } from "./cache.service";
import { CronLockService } from "./cron-lock.service";
import { RedisService } from "./redis.service";

@Global()
@Module({
  providers: [RedisService, CacheService, CronLockService],
  exports: [RedisService, CacheService, CronLockService],
})
export class RedisModule {}
