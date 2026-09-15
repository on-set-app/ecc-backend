import request from "supertest";
import type { TokenPair } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

describe("integration — auth flow (OTP → pair → refresh → reuse detection)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;

  const PHONE = "01012345678";
  const NORMALIZED_PHONE = "+201012345678";

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    redis = ctx.app.get(RedisService);
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    ctx.sms.clear();
    await redis.getClient().flushdb();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany({ where: { phone: NORMALIZED_PHONE } });
  });

  async function requestOtp(): Promise<string> {
    await request(ctx.app.getHttpServer())
      .post("/v1/auth/otp/request")
      .send({ phone: PHONE })
      .expect(204);
    return ctx.sms.lastCodeFor(PHONE);
  }

  async function verifyOtp(code: string): Promise<TokenPair> {
    const res = await request(ctx.app.getHttpServer())
      .post("/v1/auth/otp/verify")
      .send({ phone: PHONE, code })
      .expect(200);
    return res.body as TokenPair;
  }

  it("issues a token pair after a successful OTP verification", async () => {
    const code = await requestOtp();
    const pair = await verifyOtp(code);

    expect(pair.accessToken).toBeTruthy();
    expect(pair.refreshToken).toBeTruthy();
    expect(pair.expiresIn).toBeGreaterThan(0);
    expect(pair.user.role).toBe("TALENT");
    expect(pair.user.locale).toBe("ar");

    const user = await prisma.user.findUnique({
      where: { phone: NORMALIZED_PHONE },
    });
    expect(user).not.toBeNull();

    const activeTokens = await prisma.refreshToken.count({
      where: { userId: user!.id, revokedAt: null },
    });
    expect(activeTokens).toBe(1);
  });

  it("rejects an incorrect OTP code", async () => {
    await requestOtp();
    await request(ctx.app.getHttpServer())
      .post("/v1/auth/otp/verify")
      .send({ phone: PHONE, code: "000000" })
      .expect(400);
  });

  it("rotates the refresh token and revokes the previous one", async () => {
    const code = await requestOtp();
    const first = await verifyOtp(code);

    const res = await request(ctx.app.getHttpServer())
      .post("/v1/auth/refresh")
      .send({ refreshToken: first.refreshToken })
      .expect(200);

    const second = res.body as TokenPair;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.accessToken).not.toBe(first.accessToken);

    const user = await prisma.user.findUniqueOrThrow({
      where: { phone: NORMALIZED_PHONE },
    });
    const activeCount = await prisma.refreshToken.count({
      where: { userId: user.id, revokedAt: null },
    });
    expect(activeCount).toBe(1);

    const revokedCount = await prisma.refreshToken.count({
      where: { userId: user.id, revokedAt: { not: null } },
    });
    expect(revokedCount).toBe(1);
  });

  it("detects refresh-token reuse and revokes the entire family", async () => {
    const code = await requestOtp();
    const first = await verifyOtp(code);

    // Rotate once — `first.refreshToken` is now revoked.
    await request(ctx.app.getHttpServer())
      .post("/v1/auth/refresh")
      .send({ refreshToken: first.refreshToken })
      .expect(200);

    // Replay the already-rotated (revoked) token.
    await request(ctx.app.getHttpServer())
      .post("/v1/auth/refresh")
      .send({ refreshToken: first.refreshToken })
      .expect(401);

    // Reuse detection must invalidate every active refresh token for the user.
    const user = await prisma.user.findUniqueOrThrow({
      where: { phone: NORMALIZED_PHONE },
    });
    const activeAfterReuse = await prisma.refreshToken.count({
      where: { userId: user.id, revokedAt: null },
    });
    expect(activeAfterReuse).toBe(0);
  });

  it("rejects refresh with an unknown/tampered token", async () => {
    await request(ctx.app.getHttpServer())
      .post("/v1/auth/refresh")
      .send({ refreshToken: "not-a-real-token" })
      .expect(401);
  });
});
