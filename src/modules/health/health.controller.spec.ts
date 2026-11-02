import type {
  HealthCheckService,
  PrismaHealthIndicator,
} from "@nestjs/terminus";

import type { AppConfigService } from "../../config/config.service";
import type { PrismaService } from "../../infra/prisma/prisma.service";
import type { RedisService } from "../../infra/redis/redis.service";

import { HealthController } from "./health.controller";

function controller(gitSha: string | undefined, redisConfigured = false) {
  const health = {
    check: jest.fn(async (checks: Array<() => Promise<unknown>>) => {
      await Promise.all(checks.map((c) => c()));
      return { status: "ok", checks: checks.length };
    }),
  };
  const redis = {
    isConfigured: () => redisConfigured,
    ping: jest.fn().mockResolvedValue(true),
  };
  const ctrl = new HealthController(
    health as unknown as HealthCheckService,
    {
      pingCheck: jest.fn().mockResolvedValue({}),
    } as unknown as PrismaHealthIndicator,
    {} as PrismaService,
    redis as unknown as RedisService,
    { build: { gitSha } } as unknown as AppConfigService,
  );
  return { ctrl, health, redis };
}

describe("HealthController", () => {
  it("live reports the build's git SHA so a deploy gate can check the revision", async () => {
    await expect(controller("abc1234").ctrl.live()).resolves.toEqual({
      status: "ok",
      sha: "abc1234",
    });
  });

  it("live reports a null SHA when GIT_SHA is unset", async () => {
    await expect(controller(undefined).ctrl.live()).resolves.toEqual({
      status: "ok",
      sha: null,
    });
  });

  it("ready checks Postgres only when Redis is not configured", async () => {
    const { ctrl, redis } = controller("x", false);
    await expect(ctrl.ready()).resolves.toMatchObject({ checks: 1 });
    expect(redis.ping).not.toHaveBeenCalled();
  });

  it("ready also pings Redis when it is configured", async () => {
    const { ctrl, redis } = controller("x", true);
    await expect(ctrl.ready()).resolves.toMatchObject({ checks: 2 });
    expect(redis.ping).toHaveBeenCalled();
  });
});
