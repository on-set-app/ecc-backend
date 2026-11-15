import request from "supertest";
import { getOptionsToken } from "@nestjs/throttler";
import { AppConfigService } from "../../src/config/config.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import {
  apiThrottlerOptions,
  API_READ_LIMIT,
  API_WRITE_LIMIT,
  IP_BURST_LIMIT,
} from "../../src/common/guards/api-throttler.guard";
import {
  CLIENT_IP_HEADER,
  PROXY_SECRET_HEADER,
} from "../../src/common/middleware/client-ip.middleware";
import { createTestApp, type TestApp } from "../helpers/test-app";

// Exercise the real global guards, including their order, with enforcement ON.
describe("API rate limits", () => {
  const proxySecret = "rate-limit-test-proxy-secret-32-characters";
  const users: string[] = [];
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: string[];
  let ip: string;
  let sequence = 0;

  beforeAll(async () => {
    const config = AppConfigService.fromProcessEnv();
    Object.defineProperty(config, "proxy", {
      value: { sharedSecret: proxySecret },
    });
    ctx = await createTestApp((b) =>
      b
        .overrideProvider(AppConfigService)
        .useValue(config)
        .overrideProvider(getOptionsToken())
        .useValue({ ...apiThrottlerOptions(), skipIf: () => false }),
    );
    prisma = ctx.app.get(PrismaService);
  });

  beforeEach(async () => {
    ip = `192.0.2.${++sequence}`;
    tokens = [];
    for (let i = 0; i < 2; i++) {
      const user = await prisma.user.create({
        data: {
          role: "TALENT",
          roleConfirmedAt: new Date(),
          talentProfile: {
            create: {
              displayName: "Rate limit test",
              gender: "MALE",
              dob: new Date("1990-01-01"),
              city: "Cairo",
              governorate: "Cairo",
              categories: [],
              languages: [],
              dialects: [],
              skills: [],
            },
          },
        },
      });
      users.push(user.id);
      tokens.push(
        (
          await ctx.app
            .get(TokenService)
            .issuePair({ userId: user.id, role: "TALENT" })
        ).accessToken,
      );
    }
  });

  afterAll(async () => {
    await prisma.deviceToken.deleteMany({ where: { userId: { in: users } } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await ctx.close();
  });

  const profile = (token: string, address = ip) =>
    request(ctx.app.getHttpServer())
      .get("/v1/talents/me")
      .set("Authorization", `Bearer ${token}`)
      .set(CLIENT_IP_HEADER, address)
      .set(PROXY_SECRET_HEADER, proxySecret);
  const device = (token: string, index: number) =>
    request(ctx.app.getHttpServer())
      .post("/v1/me/devices")
      .set("Authorization", `Bearer ${token}`)
      .set(CLIENT_IP_HEADER, ip)
      .set(PROXY_SECRET_HEADER, proxySecret)
      .send({
        token: `rate-limit-test-${sequence}-${index}`,
        platform: "IOS",
        buildType: "STANDALONE",
      });

  it("allows normal profile reads beyond the former 60-per-hour cap", async () => {
    for (let i = 0; i < 65; i++) await profile(tokens[0]).expect(200);
    const response = await profile(tokens[0]).expect(200);
    expect(Number(response.headers["x-ratelimit-limit"])).toBe(API_READ_LIMIT);
    expect(Number(response.headers["x-ratelimit-reset"])).toBeLessThanOrEqual(
      60,
    );
    // Another endpoint has its own quota.
    await device(tokens[0], 0).expect(200);
  });

  it("isolates accounts on one IP while keeping the same account limited across IPs", async () => {
    for (let i = 0; i < API_READ_LIMIT; i++)
      await profile(tokens[0]).expect(200);
    const limited = await profile(tokens[0]).expect(429);
    expect(limited.body).toMatchObject({
      code: "RATE_LIMITED",
      title: "Too many requests",
    });
    expect(limited.body.params.retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(limited.headers["retry-after"])).toBe(
      limited.body.params.retryAfterSeconds,
    );
    expect(limited.headers["cache-control"]).toBe("no-store");
    await profile(tokens[1]).expect(200);
    await profile(tokens[0], "198.51.100.1")
      .set("x-user-id", users.at(-1)!)
      .expect(429);
  });

  it("isolates device-registration quotas for new users on the same network", async () => {
    for (let i = 0; i < API_WRITE_LIMIT; i++)
      await device(tokens[0], 0).expect(200);
    await device(tokens[0], 0).expect(429);
    await device(tokens[1], 1).expect(200);
    await profile(tokens[0]).expect(200);
  });

  it("separates signed-in public reads from anonymous traffic on the same IP", async () => {
    const health = (token?: string) => {
      const req = request(ctx.app.getHttpServer())
        .get("/v1/health/live")
        .set(CLIENT_IP_HEADER, ip)
        .set(PROXY_SECRET_HEADER, proxySecret);
      return token ? req.set("Authorization", `Bearer ${token}`) : req;
    };
    for (let i = 0; i < API_READ_LIMIT; i++)
      await health(tokens[0]).expect(200);
    await health(tokens[0]).expect(429);
    await health(tokens[1]).expect(200);
    await health().expect(200);
  });

  it("preserves the hourly public OTP limit even with different valid bearers", async () => {
    const otp = (token: string, address = ip) =>
      request(ctx.app.getHttpServer())
        .post("/v1/auth/otp/verify")
        .set("Authorization", `Bearer ${token}`)
        .set(CLIENT_IP_HEADER, address)
        .set(PROXY_SECRET_HEADER, proxySecret)
        .send({});
    // Invalid input never sends an email or reaches OTP verification.
    for (let i = 0; i < 60; i++) await otp(tokens[0]).expect(400);
    const limited = await otp(tokens[1]).expect(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(60);
    await otp(tokens[1], "198.51.100.2").expect(400);
  });

  it("limits unauthenticated bursts before JWT checks across multiple routes", async () => {
    const anonymous = (path: string) =>
      request(ctx.app.getHttpServer())
        .get(path)
        .set(CLIENT_IP_HEADER, ip)
        .set(PROXY_SECRET_HEADER, proxySecret);
    for (let i = 0; i < IP_BURST_LIMIT; i++) {
      await anonymous(i % 2 ? "/v1/talents/me" : "/v1/producers/me").expect(
        401,
      );
    }
    const limited = await anonymous("/v1/talents/me").expect(429);
    expect(limited.body.code).toBe("RATE_LIMITED");
    expect(Number(limited.headers["retry-after"])).toBeLessThanOrEqual(10);
  });
});
