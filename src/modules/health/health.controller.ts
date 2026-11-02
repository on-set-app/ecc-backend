import { Controller, Get } from "@nestjs/common";
import {
  HealthCheck,
  HealthCheckService,
  type HealthIndicatorResult,
  PrismaHealthIndicator,
} from "@nestjs/terminus";

import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { AppConfigService } from "../../config/config.service";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { RedisService } from "../../infra/redis/redis.service";

@RoleScope("PUBLIC")
@Controller({ path: "health", version: "1" })
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly prismaIndicator: PrismaHealthIndicator,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly config: AppConfigService,
  ) {}

  @Public()
  @Get("live")
  @HealthCheck()
  live(): Promise<{ status: string; sha: string | null }> {
    // The deploy gate compares `sha` with the revision it just rolled out.
    return Promise.resolve({
      status: "ok",
      sha: this.config.build.gitSha ?? null,
    });
  }

  @Public()
  @Get("ready")
  @HealthCheck()
  async ready(): Promise<ReturnType<HealthCheckService["check"]>> {
    return this.health.check([
      () =>
        this.prismaIndicator.pingCheck("postgres", this.prisma, {
          timeout: 1500,
        }),
      // Redis is optional (only auth may use it): checked only when set.
      ...(this.redis.isConfigured() ? [() => this.checkRedis()] : []),
    ]);
  }

  private async checkRedis(): Promise<HealthIndicatorResult> {
    const ok = await this.redis.ping();
    if (!ok) {
      return { redis: { status: "down" } };
    }
    return { redis: { status: "up" } };
  }
}
