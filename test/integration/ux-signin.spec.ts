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
  VERIFY_SEND_PER_USER_PER_DAY,
  VERIFY_SEND_PER_USER_PER_HOUR,
} from "../../src/modules/auth/account-code/account-code.constants";
import {
  CODE_GUESS_FAILURES_PER_DAY,
  CODE_GUESS_FAILURES_PER_HOUR,
  RATE_LIMIT_SCOPES,
} from "../../src/modules/auth/otp/otp.constants";
import { ReferralFixtures, TALENT_PROFILE_BODY } from "../helpers/referral";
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
const NEW_PASSWORD = "another good password";
const COOLDOWN_SECONDS = 30;
const HOUR_MS = 3_600_000;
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

  /** Move a limit's window back, as time passing would. */
  async function ageBucket(key: string, ms: number): Promise<void> {
    await prisma.authRateLimit.update({
      where: { key },
      data: { windowStart: new Date(Date.now() - ms) },
    });
  }

  async function bucketCount(key: string): Promise<number> {
    return (
      (await prisma.authRateLimit.findUnique({ where: { key } }))?.count ?? 0
    );
  }

  const resetWith = (code: string, address = email) =>
    post("/v1/auth/password/reset", {
      email: address,
      code,
      newPassword: NEW_PASSWORD,
    });
  const requestLoginCode = () =>
    post("/v1/auth/otp/request", { email }).expect(204);
  const loginWith = (code: string) =>
    post("/v1/auth/otp/verify", { email, code });

  /** The payload of a JWT, unverified. */
  function claimsOf(jwt: string): Record<string, unknown> {
    return JSON.parse(
      Buffer.from(jwt.split(".")[1]!, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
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

    it("security review: caps sends per account per day as well", async () => {
      const { id, accessToken } = await signUp();
      const dayKey = `${RATE_LIMIT_SCOPES.VERIFY_SEND_USER_DAY}:${id}`;
      await fillBucket(dayKey, VERIFY_SEND_PER_USER_PER_DAY);
      const res = await sendCode(accessToken);
      expectTooMany(res);
      // The day's window, not the hour's.
      expect(res.body.params.retryAfterSeconds).toBeGreaterThan(3600);
      expect(await prisma.accountCode.count({ where: { userId: id } })).toBe(0);
      await prisma.authRateLimit.delete({ where: { key: dayKey } });
      await sendCode(accessToken).expect(204);
    });

    it("security review: a proof that unlinks an identity the provider did not vouch for ends every session; the password stays", async () => {
      const first = await signUp();
      const second = (
        await post("/v1/auth/password/login", {
          email,
          password: PASSWORD,
        }).expect(200)
      ).body as { accessToken: string; refreshToken: string };
      await prisma.authIdentity.createMany({
        data: [
          {
            userId: first.id,
            provider: "APPLE",
            subject: `${PREFIX}apple-${first.id}`,
            email,
            emailVerified: false,
          },
          {
            userId: first.id,
            provider: "GOOGLE",
            subject: `${PREFIX}google-${first.id}`,
            email,
            emailVerified: true,
          },
        ],
      });

      await sendCode(first.accessToken).expect(204);
      const res = await verify(first.accessToken, verifyCode()).expect(200);
      expect(res.body).toEqual({
        emailVerified: true,
        session: expect.objectContaining({
          accessToken: expect.any(String),
          refreshToken: expect.any(String),
        }),
      });

      // Only the unvouched identity goes.
      const left = await prisma.authIdentity.findMany({
        where: { userId: first.id },
      });
      expect(left.map((i) => i.provider)).toEqual(["GOOGLE"]);
      // Every session made before the proof is over, the caller's included.
      for (const old of [first, second]) {
        await post("/v1/auth/refresh", {
          refreshToken: old.refreshToken,
        }).expect(401);
        await me(old.accessToken).expect(401);
      }
      // The new one works, and so does the password.
      const fresh = res.body.session as { accessToken: string };
      expect((await me(fresh.accessToken).expect(200)).body.emailVerified).toBe(
        true,
      );
      await post("/v1/auth/password/login", {
        email,
        password: PASSWORD,
      }).expect(200);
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

    describe("a talent typed earlier without a code (PR #54 follow-up)", () => {
      const login = () =>
        post("/v1/auth/password/login", { email, password: PASSWORD }).expect(
          200,
        );
      const refresh = (refreshToken: string) =>
        post("/v1/auth/refresh", { refreshToken });
      const createProfile = (bearer: string) =>
        post("/v1/talents/me", TALENT_PROFILE_BODY, bearer);

      /** Typed TALENT with the switch off, then the switch turned on with a start before that. */
      async function typedTalentWithoutSeat(): Promise<{
        id: string;
        bearer: string;
      }> {
        const { id, accessToken } = await signUp();
        const typed = await chooseType(accessToken, { type: "TALENT" }).expect(
          200,
        );
        await fx.setSwitch({
          talentReferralRequired: true,
          talentReferralRequiredSince: new Date(
            Date.now() - 24 * 3600_000,
          ).toISOString(),
        });
        return { id, bearer: typed.body.accessToken };
      }

      it("redeems a code through POST /v1/auth/account-type, after which the profile can be made", async () => {
        const { id, bearer } = await typedTalentWithoutSeat();
        const blocked = await createProfile(bearer);
        expect(blocked.body.code).toBe("REFERRAL_CODE_REQUIRED");

        // Without a code: answered as before, nothing written.
        await chooseType(bearer, { type: "TALENT" }).expect(200);
        expect(
          await prisma.referralRedemption.count({ where: { userId: id } }),
        ).toBe(0);

        // A bad code gets a first-time choice's refusal and writes nothing.
        const bad = await chooseType(bearer, {
          type: "TALENT",
          referralCode: `NOPE${process.pid}X${++codeSeq}`,
        }).expect(400);
        expect(bad.body.code).toBe("REFERRAL_CODE_INVALID");
        expect(
          await prisma.referralRedemption.count({ where: { userId: id } }),
        ).toBe(0);

        const owner = await fx.talent("Inviter Late");
        const code = await fx.personalCode(
          owner.id,
          `UXSI${process.pid}L${++codeSeq}`,
        );
        const redeemed = await chooseType(bearer, {
          type: "TALENT",
          referralCode: code.code,
        }).expect(200);
        expect(redeemed.body.user).toMatchObject({
          role: "TALENT",
          roleConfirmed: true,
        });
        expect(
          await prisma.referralRedemption.findUniqueOrThrow({
            where: { userId: id },
          }),
        ).toMatchObject({ codeId: code.id, inviterUserId: owner.id });

        // The same call again takes no second seat; a new code is not used.
        const secondOwner = await fx.talent("Inviter Other");
        const other = await fx.personalCode(
          secondOwner.id,
          `UXSI${process.pid}M${++codeSeq}`,
        );
        await chooseType(redeemed.body.accessToken, {
          type: "TALENT",
          referralCode: other.code,
        }).expect(200);
        expect(
          await prisma.referralRedemption.count({ where: { userId: id } }),
        ).toBe(1);
        for (const [codeId, uses] of [
          [code.id, 1],
          [other.id, 0],
        ] as const) {
          expect(
            (
              await prisma.referralCode.findUniqueOrThrow({
                where: { id: codeId },
              })
            ).usesCount,
          ).toBe(uses);
        }

        await createProfile(redeemed.body.accessToken).expect(201);
        // Once the profile exists, a code is ignored (as POST /auth/role).
        await chooseType(redeemed.body.accessToken, {
          type: "TALENT",
          referralCode: other.code,
        }).expect(200);
        expect(
          (
            await prisma.referralCode.findUniqueOrThrow({
              where: { id: other.id },
            })
          ).usesCount,
        ).toBe(0);
      });

      it("takes one seat for two parallel calls with a code", async () => {
        const { id, bearer } = await typedTalentWithoutSeat();
        const owner = await fx.talent("Inviter Twice");
        const code = await fx.personalCode(
          owner.id,
          `UXSI${process.pid}P${++codeSeq}`,
        );
        const results = await Promise.all([
          chooseType(bearer, { type: "TALENT", referralCode: code.code }),
          chooseType(bearer, { type: "TALENT", referralCode: code.code }),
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

      it("signs other devices out only when something is written", async () => {
        const { bearer } = await typedTalentWithoutSeat();
        const otherDevice = await login();

        // A repeat that writes nothing: the other device keeps its session.
        await chooseType(bearer, { type: "TALENT" }).expect(200);
        const kept = await refresh(otherDevice.body.refreshToken).expect(200);

        // Taking the seat writes: other refresh tokens end.
        const owner = await fx.talent("Inviter Sessions");
        const code = await fx.personalCode(
          owner.id,
          `UXSI${process.pid}S${++codeSeq}`,
        );
        await chooseType(bearer, {
          type: "TALENT",
          referralCode: code.code,
        }).expect(200);
        const ended = await refresh(kept.body.refreshToken);
        expect(ended.status).toBe(401);
      });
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
  // ---------------------------------------------------------------------------
  // security review: one wrong-code budget per address, and purposes apart
  // ---------------------------------------------------------------------------

  describe("the wrong-code budget of an address", () => {
    const hourKey = () => `${RATE_LIMIT_SCOPES.CODE_GUESS_HOUR}:${email}`;
    const dayKey = () => `${RATE_LIMIT_SCOPES.CODE_GUESS_DAY}:${email}`;

    /** Five wrong guesses: the live verification code is closed. */
    async function spendCode(bearer: string): Promise<void> {
      const code = verifyCode();
      for (let i = 0; i < 5; i += 1) {
        const res = await verify(bearer, wrong(code)).expect(400);
        expect(res.body.code).toBe("OTP_INVALID");
      }
    }

    it("counts wrong codes across re-sends and purposes; once spent, even the right code answers as a wrong one", async () => {
      const { id, accessToken } = await signUp();
      // Two codes, five wrong guesses each: a new code restarts its own
      // attempts, never the address's budget.
      await sendCode(accessToken).expect(204);
      await spendCode(accessToken);
      await pastCooldown(id, "EMAIL_VERIFICATION");
      await sendCode(accessToken).expect(204);
      await spendCode(accessToken);
      expect(await bucketCount(hourKey())).toBe(CODE_GUESS_FAILURES_PER_HOUR);

      // A third code, all attempts left: refused unchecked, as a wrong code.
      await pastCooldown(id, "EMAIL_VERIFICATION");
      await sendCode(accessToken).expect(204);
      const third = verifyCode();
      expect((await verify(accessToken, third).expect(400)).body.code).toBe(
        "OTP_INVALID",
      );
      // The same budget covers the reset code and the login code.
      await post("/v1/auth/password/forgot", { email }).expect(204);
      const resetCode = ctx.email.lastAccountCodeFor(email, "PASSWORD_RESET");
      expect((await resetWith(resetCode).expect(400)).body.code).toBe(
        "RESET_CODE_INVALID",
      );
      await requestLoginCode();
      expect(
        (await loginWith(ctx.email.lastCodeFor(email)).expect(400)).body.code,
      ).toBe("OTP_INVALID");

      // Nothing was compared: no attempt spent, nothing proven, and the
      // refusals themselves are not counted.
      const codes = await prisma.accountCode.findMany({
        where: { userId: id },
      });
      expect(codes.map((c) => c.attempts)).toEqual([0, 0]);
      expect(
        (await prisma.emailOtp.findUniqueOrThrow({ where: { email } }))
          .attempts,
      ).toBe(0);
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id } }))
          .emailVerifiedAt,
      ).toBeNull();
      expect(await bucketCount(hourKey())).toBe(CODE_GUESS_FAILURES_PER_HOUR);
      expect(await bucketCount(dayKey())).toBe(CODE_GUESS_FAILURES_PER_HOUR);

      // The hour passes. The day still holds ten, so ten more wrong codes
      // spend it, and a new hour does not help.
      await ageBucket(hourKey(), HOUR_MS + 60_000);
      await spendCode(accessToken);
      await pastCooldown(id, "EMAIL_VERIFICATION");
      await sendCode(accessToken).expect(204);
      await spendCode(accessToken);
      expect(await bucketCount(dayKey())).toBe(CODE_GUESS_FAILURES_PER_DAY);
      await ageBucket(hourKey(), HOUR_MS + 60_000);
      await pastCooldown(id, "EMAIL_VERIFICATION");
      await sendCode(accessToken).expect(204);
      const fifth = verifyCode();
      expect((await verify(accessToken, fifth).expect(400)).body.code).toBe(
        "OTP_INVALID",
      );

      // Once the day has passed too, the right code counts again.
      await ageBucket(dayKey(), 24 * HOUR_MS + 60_000);
      await verify(accessToken, fifth).expect(200);
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id } }))
          .emailVerifiedAt,
      ).not.toBeNull();
    });

    it("never counts a right code or a check with no live code", async () => {
      const { accessToken } = await signUp();
      // No code sent yet: nothing to guess, nothing counted.
      await verify(accessToken, "123456").expect(400);
      await resetWith("123456").expect(400);
      // An address with no account, at the reset door.
      const nobody = fx.email();
      await resetWith("123456", nobody).expect(400);
      await sendCode(accessToken).expect(204);
      await verify(accessToken, verifyCode()).expect(200);

      expect(await bucketCount(hourKey())).toBe(0);
      expect(await bucketCount(dayKey())).toBe(0);
      expect(
        await bucketCount(`${RATE_LIMIT_SCOPES.CODE_GUESS_HOUR}:${nobody}`),
      ).toBe(0);
    });
  });

  describe("each code answers for its own purpose only", () => {
    it("refuses a reset code at verify, and a verification or login code at reset", async () => {
      const { id, accessToken } = await signUp();
      await sendCode(accessToken).expect(204);
      const verification = verifyCode();
      await post("/v1/auth/password/forgot", { email }).expect(204);
      const resetCode = ctx.email.lastAccountCodeFor(email, "PASSWORD_RESET");
      await requestLoginCode();
      const login = ctx.email.lastCodeFor(email);

      // Six-digit codes can coincide by chance; only distinct ones tell.
      if (resetCode !== verification) {
        expect(
          (await verify(accessToken, resetCode).expect(400)).body.code,
        ).toBe("OTP_INVALID");
        expect((await resetWith(verification).expect(400)).body.code).toBe(
          "RESET_CODE_INVALID",
        );
        expect((await loginWith(verification).expect(400)).body.code).toBe(
          "OTP_INVALID",
        );
      }
      if (login !== resetCode) {
        expect((await resetWith(login).expect(400)).body.code).toBe(
          "RESET_CODE_INVALID",
        );
      }
      if (login !== verification) {
        expect((await verify(accessToken, login).expect(400)).body.code).toBe(
          "OTP_INVALID",
        );
      }
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id } }))
          .emailVerifiedAt,
      ).toBeNull();

      // Each still works for its own purpose.
      await verify(accessToken, verification).expect(200);
      await resetWith(resetCode).expect(200);
      await post("/v1/auth/password/login", {
        email,
        password: NEW_PASSWORD,
      }).expect(200);
    });
  });

  // ---------------------------------------------------------------------------
  // old builds, and the refresh rotation
  // ---------------------------------------------------------------------------

  describe("an app built before this phase", () => {
    it("signs up without a type, sets it with POST /v1/auth/role, and uses talent routes with the pair it returns", async () => {
      const { accessToken } = await signUp();
      expect(claimsOf(accessToken)).toMatchObject({ tp: true });

      const res = await post(
        "/v1/auth/role",
        { role: "TALENT" },
        accessToken,
      ).expect(200);
      expect(res.body.user).toMatchObject({
        role: "TALENT",
        roleConfirmed: true,
      });
      expect(claimsOf(res.body.accessToken)).not.toHaveProperty("tp");
      const talentRoute = await request(baseUrl)
        .get("/v1/talents/me")
        .set("Authorization", `Bearer ${res.body.accessToken}`);
      expect(talentRoute.body.code).not.toBe("ACCOUNT_TYPE_REQUIRED");
      expect((await me(res.body.accessToken).expect(200)).body).toMatchObject({
        role: "TALENT",
        roleConfirmed: true,
      });
    });

    it("can still switch the type with POST /v1/auth/role while no profile exists; account-type stays set-once", async () => {
      const { id, accessToken } = await signUp();
      const typed = await chooseType(accessToken, { type: "TALENT" }).expect(
        200,
      );
      // The old endpoint keeps its rule: a switch is refused only once a
      // live profile of the type being left exists.
      const switched = await post(
        "/v1/auth/role",
        { role: "PRODUCER" },
        typed.body.accessToken,
      ).expect(200);
      expect(switched.body.user.role).toBe("PRODUCER");

      const bearer = switched.body.accessToken;
      const back = await chooseType(bearer, { type: "TALENT" }).expect(409);
      expect(back.body.code).toBe("ACCOUNT_TYPE_ALREADY_SET");
      expect(back.body.params).toEqual({ type: "PRODUCER" });
      await chooseType(bearer, { type: "PRODUCER" }).expect(200);
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id } })).role,
      ).toBe("PRODUCER");
    });
  });

  describe("POST /v1/auth/refresh", () => {
    it("rotates a typeless account's refresh token to a pair marked tp", async () => {
      // A refresh token never carries tp, before this phase or after: the
      // rotation reads the account.
      const { refreshToken } = await signUp();
      expect(claimsOf(refreshToken)).not.toHaveProperty("tp");

      const res = await post("/v1/auth/refresh", { refreshToken }).expect(200);
      expect(claimsOf(res.body.accessToken)).toMatchObject({
        role: "TALENT",
        tp: true,
      });
      expect(res.body.user.roleConfirmed).toBe(false);
    });

    it("mints the role the account has now, not the one in the refresh token", async () => {
      const { id, refreshToken } = await signUp();
      expect(claimsOf(refreshToken)).toMatchObject({ role: "TALENT" });
      // As a role change racing this refresh would leave it.
      await prisma.user.update({ where: { id }, data: { role: "PRODUCER" } });

      const res = await post("/v1/auth/refresh", { refreshToken }).expect(200);
      expect(res.body.user.role).toBe("PRODUCER");
      expect(claimsOf(res.body.accessToken)).toMatchObject({
        role: "PRODUCER",
      });
      expect(claimsOf(res.body.refreshToken)).toMatchObject({
        role: "PRODUCER",
      });
    });
  });
});
