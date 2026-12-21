import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import request from "supertest";

import { LEGAL_DOC_VERSIONS } from "@shared";

import {
  CLIENT_IP_HEADER,
  PROXY_SECRET_HEADER,
} from "../../src/common/middleware/client-ip.middleware";
import { AppConfigService } from "../../src/config/config.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import {
  VERIFY_CHECK_PER_IP_PER_HOUR,
  VERIFY_SEND_PER_IP_PER_HOUR,
  VERIFY_SEND_PER_USER_PER_HOUR,
} from "../../src/modules/auth/account-code/account-code.constants";
import { RATE_LIMIT_SCOPES } from "../../src/modules/auth/otp/otp.constants";
import { ReferralFixtures } from "../helpers/referral";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// UX phase B1 — sign-in over HTTP (docs/ux-phase/B1-sign-in.md): the email
// verification code, the account type chosen after sign-up, GET /v1/me, and
// the resend cooldown of the reset code. This app runs with a real 30-second
// cooldown (the shared integration env turns it off). Every test signs up
// from its own client IP (198.18.0.0/15, the benchmarking range) through the
// trusted proxy headers.
// =============================================================================

const PREFIX = `uxsi-${process.pid}-`;
const PROXY_SECRET = "ux-signin-proxy-secret-0123456789abcdef";
const IP_PREFIX = "198.18.0.";
const PASSWORD = "correct horse battery";
const COOLDOWN_SECONDS = 30;
const CONSENT = {
  termsVersion: LEGAL_DOC_VERSIONS.TERMS,
  privacyVersion: LEGAL_DOC_VERSIONS.PRIVACY,
  locale: "en" as const,
};

describe("integration — UX phase B1 sign-in", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let fx: ReferralFixtures;
  let baseUrl: string;
  let ipSeq = 0;
  let codeSeq = 0;
  let ip: string;
  let email: string;

  async function sweep(): Promise<void> {
    await fx.sweep();
    await prisma.authRateLimit.deleteMany({
      where: {
        OR: [
          { key: { contains: PREFIX } },
          { key: { contains: `:${IP_PREFIX}` } },
        ],
      },
    });
  }

  beforeAll(async () => {
    const config = AppConfigService.fromProcessEnv({
      ...process.env,
      PROXY_SHARED_SECRET: PROXY_SECRET,
      OTP_RESEND_COOLDOWN_SECONDS: String(COOLDOWN_SECONDS),
    });
    ctx = await createTestApp((b) =>
      b.overrideProvider(AppConfigService).useValue(config),
    );
    await ctx.app.listen(0, "127.0.0.1");
    const server = ctx.app.getHttpServer() as Server;
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    prisma = ctx.app.get(PrismaService);
    fx = new ReferralFixtures(prisma, ctx, PREFIX);
    await sweep();
  });

  afterAll(async () => {
    await sweep();
    await ctx.close();
  });

  beforeEach(async () => {
    ip = `${IP_PREFIX}${++ipSeq}`;
    email = fx.email();
    ctx.email.clear();
    await fx.resetSwitch();
  });

  // ---------------------------------------------------------------------------
  // helpers
  // ---------------------------------------------------------------------------

  function post(
    path: string,
    body: unknown,
    bearer?: string,
    from = ip,
  ): request.Test {
    const req = request(baseUrl)
      .post(path)
      .set(CLIENT_IP_HEADER, from)
      .set(PROXY_SECRET_HEADER, PROXY_SECRET);
    if (bearer) req.set("Authorization", `Bearer ${bearer}`);
    return req.send(body as object);
  }

  const me = (bearer: string) =>
    request(baseUrl).get("/v1/me").set("Authorization", `Bearer ${bearer}`);

  /** A password sign-up without a role: no type yet, email to verify. */
  async function signUp(
    over: Record<string, unknown> = {},
  ): Promise<{ id: string; accessToken: string; refreshToken: string }> {
    const res = await post("/v1/auth/password/signup", {
      email,
      password: PASSWORD,
      consent: CONSENT,
      ...over,
    }).expect(200);
    return {
      id: res.body.user.id,
      accessToken: res.body.accessToken,
      refreshToken: res.body.refreshToken,
    };
  }

  const sendCode = (bearer: string, from = ip) =>
    post("/v1/auth/email/verify/send", {}, bearer, from);
  const verify = (bearer: string, code: string, from = ip) =>
    post("/v1/auth/email/verify", { code }, bearer, from);
  const chooseType = (bearer: string, body: Record<string, unknown>) =>
    post("/v1/auth/account-type", body, bearer);
  const verifyCode = (address = email) =>
    ctx.email.lastAccountCodeFor(address, "EMAIL_VERIFICATION");
  const wrong = (code: string) => (code === "000000" ? "111111" : "000000");

  /** Move the last send back past the cooldown, as time passing would. */
  async function pastCooldown(
    userId: string,
    purpose: "PASSWORD_RESET" | "EMAIL_VERIFICATION",
  ): Promise<void> {
    await prisma.accountCode.update({
      where: { userId_purpose: { userId, purpose } },
      data: { lastSentAt: new Date(Date.now() - COOLDOWN_SECONDS * 1000) },
    });
  }

  async function fillBucket(key: string, count: number): Promise<void> {
    await prisma.authRateLimit.upsert({
      where: { key },
      create: { key, count, windowStart: new Date() },
      update: { count, windowStart: new Date() },
    });
  }

  function expectTooMany(res: request.Response): void {
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("OTP_TOO_MANY_ATTEMPTS");
    expect(res.body.params.retryAfterSeconds).toBeGreaterThan(0);
  }

  // ---------------------------------------------------------------------------
  // email verification
  // ---------------------------------------------------------------------------

  describe("POST /v1/auth/email/verify/send + /v1/auth/email/verify", () => {
    it("emails a code; the right code verifies the address once", async () => {
      const { id, accessToken } = await signUp();
      expect((await me(accessToken).expect(200)).body.emailVerified).toBe(
        false,
      );

      await sendCode(accessToken).expect(204);
      const [mail] = ctx.email.accountCodesFor(email, "EMAIL_VERIFICATION");
      expect(mail).toMatchObject({
        purpose: "EMAIL_VERIFICATION",
        locale: "en",
        expiresInMinutes: 15,
      });
      const row = await prisma.accountCode.findUniqueOrThrow({
        where: {
          userId_purpose: { userId: id, purpose: "EMAIL_VERIFICATION" },
        },
      });
      expect(row.codeHash).not.toContain(mail!.code);

      const res = await verify(accessToken, mail!.code).expect(200);
      expect(res.body).toEqual({ emailVerified: true });
      const user = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(user.emailVerifiedAt).not.toBeNull();
      expect(await prisma.accountCode.count({ where: { userId: id } })).toBe(0);
      expect((await me(accessToken).expect(200)).body.emailVerified).toBe(true);

      // A second check answers success without a code to look at, and the
      // send says there is nothing to verify.
      await verify(accessToken, "123456").expect(200);
      const again = await sendCode(accessToken).expect(409);
      expect(again.body.code).toBe("EMAIL_ALREADY_VERIFIED");
      // The password still works.
      await post("/v1/auth/password/login", {
        email,
        password: PASSWORD,
      }).expect(200);
    });

    it("refuses a wrong code, then closes the code after 5 tries", async () => {
      const { accessToken } = await signUp();
      await sendCode(accessToken).expect(204);
      const code = verifyCode();
      for (let i = 0; i < 5; i += 1) {
        const res = await verify(accessToken, wrong(code)).expect(400);
        expect(res.body.code).toBe("OTP_INVALID");
      }
      const closed = await verify(accessToken, code).expect(429);
      expect(closed.body.code).toBe("OTP_TOO_MANY_ATTEMPTS");
      // The dead code is gone: the next check says to ask for a new one.
      expect((await verify(accessToken, code).expect(400)).body.code).toBe(
        "OTP_EXPIRED",
      );
    });

    it("refuses an expired code and a check with no code sent (OTP_EXPIRED)", async () => {
      const { id, accessToken } = await signUp();
      expect((await verify(accessToken, "123456").expect(400)).body.code).toBe(
        "OTP_EXPIRED",
      );

      await sendCode(accessToken).expect(204);
      const code = verifyCode();
      await prisma.accountCode.update({
        where: {
          userId_purpose: { userId: id, purpose: "EMAIL_VERIFICATION" },
        },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect((await verify(accessToken, code).expect(400)).body.code).toBe(
        "OTP_EXPIRED",
      );
      expect(await prisma.accountCode.count({ where: { userId: id } })).toBe(0);
    });

    it("answers 429 OTP_RESEND_COOLDOWN inside the cooldown; a resend replaces the code", async () => {
      const { id, accessToken } = await signUp();
      await sendCode(accessToken).expect(204);
      const first = verifyCode();

      const early = await sendCode(accessToken).expect(429);
      expect(early.body.code).toBe("OTP_RESEND_COOLDOWN");
      expect(early.body.params.retryAfterSeconds).toBeGreaterThan(0);
      expect(early.body.params.retryAfterSeconds).toBeLessThanOrEqual(
        COOLDOWN_SECONDS,
      );
      // A tap inside the cooldown spends nothing from the hourly budget.
      const userBucket = await prisma.authRateLimit.findUniqueOrThrow({
        where: { key: `${RATE_LIMIT_SCOPES.VERIFY_SEND_USER}:${id}` },
      });
      expect(userBucket.count).toBe(1);

      await pastCooldown(id, "EMAIL_VERIFICATION");
      await sendCode(accessToken).expect(204);
      const second = verifyCode();
      expect(
        ctx.email.accountCodesFor(email, "EMAIL_VERIFICATION"),
      ).toHaveLength(2);
      if (first !== second) {
        expect((await verify(accessToken, first).expect(400)).body.code).toBe(
          "OTP_INVALID",
        );
      }
      await verify(accessToken, second).expect(200);
    });

    it("lets the user ask again at once when the email could not be sent", async () => {
      const { id, accessToken } = await signUp();
      ctx.email.failNext();
      await sendCode(accessToken).expect(500);
      expect(await prisma.accountCode.count({ where: { userId: id } })).toBe(0);
      await sendCode(accessToken).expect(204);
    });

    it("limits sends per account and per IP, and checks per IP", async () => {
      const { id, accessToken } = await signUp();
      await fillBucket(
        `${RATE_LIMIT_SCOPES.VERIFY_SEND_USER}:${id}`,
        VERIFY_SEND_PER_USER_PER_HOUR,
      );
      expectTooMany(await sendCode(accessToken));
      expect(await prisma.accountCode.count({ where: { userId: id } })).toBe(0);
      await prisma.authRateLimit.delete({
        where: { key: `${RATE_LIMIT_SCOPES.VERIFY_SEND_USER}:${id}` },
      });

      await fillBucket(
        `${RATE_LIMIT_SCOPES.VERIFY_SEND_IP}:${ip}`,
        VERIFY_SEND_PER_IP_PER_HOUR,
      );
      expectTooMany(await sendCode(accessToken));
      await sendCode(accessToken, `${IP_PREFIX}250`).expect(204);

      await fillBucket(
        `${RATE_LIMIT_SCOPES.VERIFY_CHECK_IP}:${ip}`,
        VERIFY_CHECK_PER_IP_PER_HOUR,
      );
      expectTooMany(await verify(accessToken, verifyCode()));
      // The refused check spent no attempt on the code.
      const row = await prisma.accountCode.findUniqueOrThrow({
        where: {
          userId_purpose: { userId: id, purpose: "EMAIL_VERIFICATION" },
        },
      });
      expect(row.attempts).toBe(0);
      await verify(accessToken, verifyCode(), `${IP_PREFIX}251`).expect(200);
    });

    it("needs a session (401) and refuses a suspended account (403)", async () => {
      await post("/v1/auth/email/verify/send", {}).expect(401);
      await post("/v1/auth/email/verify", { code: "123456" }).expect(401);

      const { id, accessToken } = await signUp();
      await prisma.user.update({
        where: { id },
        data: { suspendedAt: new Date(), suspensionReason: "Spam" },
      });
      for (const res of [
        await sendCode(accessToken),
        await verify(accessToken, "123456"),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe("ACCOUNT_SUSPENDED");
      }
    });

    it("has nothing to verify for an account that was never asked to", async () => {
      // As every row made before this phase: emailVerificationRequired
      // false, emailVerifiedAt null.
      const user = await fx.talent("Old Talent");
      const bearer = (await fx.bearer(user)).slice("Bearer ".length);
      expect(
        await prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
      ).toMatchObject({
        emailVerifiedAt: null,
        emailVerificationRequired: false,
      });
      expect((await me(bearer).expect(200)).body).toMatchObject({
        roleConfirmed: true,
        emailVerified: true,
      });
      expect((await sendCode(bearer).expect(409)).body.code).toBe(
        "EMAIL_ALREADY_VERIFIED",
      );
    });

    it("rejects a code that is not 6 digits (400 VALIDATION_FAILED)", async () => {
      const { accessToken } = await signUp();
      for (const code of ["12345", "abcdef", ""]) {
        const res = await verify(accessToken, code).expect(400);
        expect(res.body.code).toBe("VALIDATION_FAILED");
      }
    });
  });

  // ---------------------------------------------------------------------------
  // reset code cooldown
  // ---------------------------------------------------------------------------

  describe("POST /v1/auth/password/forgot inside the cooldown", () => {
    it("answers 204 as always but sends nothing new", async () => {
      const { id } = await signUp();
      const forgot = () => post("/v1/auth/password/forgot", { email });
      await forgot().expect(204);
      const code = ctx.email.lastAccountCodeFor(email, "PASSWORD_RESET");

      await forgot().expect(204);
      expect(ctx.email.accountCodesFor(email, "PASSWORD_RESET")).toHaveLength(
        1,
      );

      await pastCooldown(id, "PASSWORD_RESET");
      await forgot().expect(204);
      expect(ctx.email.accountCodesFor(email, "PASSWORD_RESET")).toHaveLength(
        2,
      );
      const fresh = ctx.email.lastAccountCodeFor(email, "PASSWORD_RESET");
      if (fresh !== code) {
        const stale = await post("/v1/auth/password/reset", {
          email,
          code,
          newPassword: "another good password",
        }).expect(400);
        expect(stale.body.code).toBe("RESET_CODE_INVALID");
      }
      await post("/v1/auth/password/reset", {
        email,
        code: fresh,
        newPassword: "another good password",
      }).expect(200);
    });
  });

  // ---------------------------------------------------------------------------
  // account type
  // ---------------------------------------------------------------------------

  describe("POST /v1/auth/account-type", () => {
    it("refuses talent and producer routes until the type is chosen, then opens them", async () => {
      const { accessToken } = await signUp();
      expect((await me(accessToken).expect(200)).body).toMatchObject({
        role: "TALENT",
        roleConfirmed: false,
        email,
      });
      for (const res of [
        await request(baseUrl)
          .get("/v1/talents/me")
          .set("Authorization", `Bearer ${accessToken}`),
        await request(baseUrl)
          .get("/v1/verifications/me")
          .set("Authorization", `Bearer ${accessToken}`),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe("ACCOUNT_TYPE_REQUIRED");
      }
      // Routes every signed-in account uses stay open.
      await request(baseUrl)
        .get("/v1/notifications/me/unread-count")
        .set("Authorization", `Bearer ${accessToken}`)
        .expect(200);

      const typed = await chooseType(accessToken, { type: "TALENT" }).expect(
        200,
      );
      expect(typed.body.user).toMatchObject({
        role: "TALENT",
        roleConfirmed: true,
        emailVerified: false,
      });
      const talentRoute = await request(baseUrl)
        .get("/v1/talents/me")
        .set("Authorization", `Bearer ${typed.body.accessToken}`);
      expect(talentRoute.body.code).not.toBe("ACCOUNT_TYPE_REQUIRED");
      expect(
        (await me(typed.body.accessToken).expect(200)).body.roleConfirmed,
      ).toBe(true);
      // The refresh token handed out before the choice is revoked; the new
      // one carries the type.
      await post("/v1/auth/refresh", { refreshToken: typed.body.refreshToken })
        .expect(200)
        .expect((res) => expect(res.body.user.roleConfirmed).toBe(true));
    });

    it("sets the type once: the same type again is a no-op, another is 409", async () => {
      const { id, accessToken } = await signUp();
      const first = await chooseType(accessToken, { type: "PRODUCER" }).expect(
        200,
      );
      expect(first.body.user.role).toBe("PRODUCER");
      expect(
        await prisma.user.findUniqueOrThrow({ where: { id } }),
      ).toMatchObject({ role: "PRODUCER", accountType: "AGENT_CLIENT" });

      const bearer = first.body.accessToken;
      const same = await chooseType(bearer, { type: "PRODUCER" }).expect(200);
      expect(same.body.user.roleConfirmed).toBe(true);
      const other = await chooseType(bearer, { type: "TALENT" }).expect(409);
      expect(other.body.code).toBe("ACCOUNT_TYPE_ALREADY_SET");
      expect(other.body.params).toEqual({ type: "PRODUCER" });
    });

    it("answers 409 to an account typed before this phase that asks for the other type", async () => {
      const user = await fx.talent("Old Talent");
      const bearer = (await fx.bearer(user)).slice("Bearer ".length);
      const res = await chooseType(bearer, { type: "PRODUCER" }).expect(409);
      expect(res.body.params).toEqual({ type: "TALENT" });
      await chooseType(bearer, { type: "TALENT" }).expect(200);
    });

    it("refuses GUARDIAN for now (403 ACCOUNT_TYPE_UNAVAILABLE) and unknown types (400)", async () => {
      const { id, accessToken } = await signUp();
      const guardian = await chooseType(accessToken, {
        type: "GUARDIAN",
      }).expect(403);
      expect(guardian.body.code).toBe("ACCOUNT_TYPE_UNAVAILABLE");
      expect(guardian.body.params).toEqual({ type: "GUARDIAN" });
      const unknown = await chooseType(accessToken, { type: "ADMIN" }).expect(
        400,
      );
      expect(unknown.body.code).toBe("VALIDATION_FAILED");
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id } }))
          .roleConfirmedAt,
      ).toBeNull();
    });

    it("needs a session (401)", async () => {
      await post("/v1/auth/account-type", { type: "TALENT" }).expect(401);
      await request(baseUrl).get("/v1/me").expect(401);
    });

    it("lets exactly one of two parallel different choices win", async () => {
      const { id, accessToken } = await signUp();
      const [a, b] = await Promise.all([
        chooseType(accessToken, { type: "TALENT" }),
        chooseType(accessToken, { type: "PRODUCER" }),
      ]);
      const statuses = [a.status, b.status].sort();
      expect(statuses).toEqual([200, 409]);
      const winner = a.status === 200 ? a : b;
      const loser = a.status === 200 ? b : a;
      expect(loser.body.code).toBe("ACCOUNT_TYPE_ALREADY_SET");
      expect(loser.body.params).toEqual({ type: winner.body.user.role });
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id } })).role,
      ).toBe(winner.body.user.role);
    });

    it("takes one referral seat for two parallel TALENT choices with a code", async () => {
      await fx.setSwitch({ talentReferralRequired: true });
      const owner = await fx.talent("Inviter");
      const code = await fx.personalCode(
        owner.id,
        `UXSI${process.pid}C${++codeSeq}`,
      );
      const { id, accessToken } = await signUp();
      const results = await Promise.all([
        chooseType(accessToken, { type: "TALENT", referralCode: code.code }),
        chooseType(accessToken, { type: "TALENT", referralCode: code.code }),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(
        await prisma.referralRedemption.count({ where: { userId: id } }),
      ).toBe(1);
      expect(
        (
          await prisma.referralCode.findUniqueOrThrow({
            where: { id: code.id },
          })
        ).usesCount,
      ).toBe(1);
    });

    it("takes no code for a producer, even with the switch on", async () => {
      await fx.setSwitch({ talentReferralRequired: true });
      const { id, accessToken } = await signUp();
      await chooseType(accessToken, { type: "PRODUCER" }).expect(200);
      expect(
        await prisma.referralRedemption.count({ where: { userId: id } }),
      ).toBe(0);
    });
  });
});
