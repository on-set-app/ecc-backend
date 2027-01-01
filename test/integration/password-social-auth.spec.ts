import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { User } from "@prisma/client";
import request from "supertest";

import { LEGAL_DOC_VERSIONS, type TokenPair } from "@shared";

import { hashPassword } from "../../src/common/crypto/password";
import {
  CLIENT_IP_HEADER,
  PROXY_SECRET_HEADER,
} from "../../src/common/middleware/client-ip.middleware";
import { AppConfigService } from "../../src/config/config.service";
import { CRON_JOB_NAMES } from "../../src/infra/cron/cron.constants";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { PrincipalStatusService } from "../../src/infra/principal/principal-status.service";
import { CronDispatcher } from "../../src/modules/cron/cron-dispatcher.service";
import { AccountCodeService } from "../../src/modules/auth/account-code/account-code.service";
import { RATE_LIMIT_SCOPES } from "../../src/modules/auth/otp/otp.constants";
import { PasswordHasher } from "../../src/modules/auth/password/password-hasher";
import {
  FORGOT_PER_EMAIL_PER_HOUR,
  FORGOT_PER_IP_PER_HOUR,
  LOGIN_FAILURES_PER_EMAIL_PER_HOUR,
  LOGIN_PER_IP_PER_HOUR,
  RESET_PER_IP_PER_HOUR,
  SIGNUP_PER_IP_PER_HOUR,
  SOCIAL_PER_IP_PER_HOUR,
} from "../../src/modules/auth/password/password.constants";
import { hashResetToken } from "../../src/modules/auth/password/reset-token";
import { JwksCache } from "../../src/modules/auth/social/jwks-cache";
import { JWKS_FETCHER } from "../../src/modules/auth/social/jwks.port";
import {
  APPLE_JWKS_URL,
  GOOGLE_JWKS_URL,
} from "../../src/modules/auth/social/social.constants";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { ReferralFixtures } from "../helpers/referral";
import {
  appleToken,
  googleToken,
  makeSigningKey,
  StubJwksFetcher,
  TEST_APPLE_CLIENT_ID,
  TEST_APPLE_DEV_CLIENT_ID,
  TEST_GOOGLE_CLIENT_ID,
  type SigningKey,
} from "../helpers/social-tokens";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Round 4 — email + password, Apple and Google sign-in, end to end over HTTP
// (docs/round-4/AUTH-CONTRACT.md). Apple and Google are never called: their
// key sets are served by a stub with keys generated here. Every request
// carries a per-test client IP (TEST-NET-2) through the trusted proxy
// headers, so the per-IP limits only bite where a test means them to.
// =============================================================================

const PREFIX = `pwsoc-${process.pid}-`;
const P = `PWS${process.pid}`;
const PROXY_SECRET = "password-social-auth-proxy-secret-0123456789";
const IP_PREFIX = "198.51.100.";
const PASSWORD = "correct horse battery";
const CONSENT = {
  termsVersion: LEGAL_DOC_VERSIONS.TERMS,
  privacyVersion: LEGAL_DOC_VERSIONS.PRIVACY,
  locale: "en" as const,
};

/** The app's JwksCache on a clock the test moves (its `now()` seam). */
class ClockedJwksCache extends JwksCache {
  offsetMs = 0;
  protected override now(): number {
    return Date.now() + this.offsetMs;
  }
}

/**
 * Update 5: a deletion under 30 days old is restored by signing in; the
 * locked cases below use one past the window.
 */
const pastRestoreWeek = (): Date =>
  new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);

describe("integration — email + password, Apple and Google sign-in (round 4)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let fx: ReferralFixtures;
  let baseUrl: string;
  let jwks: StubJwksFetcher;
  let cache: ClockedJwksCache;
  let appleKey: SigningKey;
  let googleKey: SigningKey;
  let ipSeq = 0;
  let codeSeq = 0;
  let subSeq = 0;
  let ip: string;
  let email: string;

  const nextCode = () => `${P}C${++codeSeq}`;
  const nextSub = (p: string) => `${p}-${process.pid}-${++subSeq}`;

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
    [appleKey, googleKey] = await Promise.all([
      makeSigningKey(`apple-${process.pid}`),
      makeSigningKey(`google-${process.pid}`),
    ]);
    jwks = new StubJwksFetcher({ apple: [appleKey], google: [googleKey] });
    const config = AppConfigService.fromProcessEnv({
      ...process.env,
      PROXY_SHARED_SECRET: PROXY_SECRET,
      APPLE_CLIENT_IDS: `${TEST_APPLE_CLIENT_ID},${TEST_APPLE_DEV_CLIENT_ID}`,
      GOOGLE_CLIENT_IDS: TEST_GOOGLE_CLIENT_ID,
    });
    ctx = await createTestApp((b) =>
      b
        .overrideProvider(AppConfigService)
        .useValue(config)
        .overrideProvider(JWKS_FETCHER)
        .useValue(jwks)
        .overrideProvider(JwksCache)
        .useFactory({
          factory: (fetcher: StubJwksFetcher) => new ClockedJwksCache(fetcher),
          inject: [JWKS_FETCHER],
        }),
    );
    const server = ctx.app.getHttpServer() as Server;
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    prisma = ctx.app.get(PrismaService);
    cache = ctx.app.get(JwksCache) as ClockedJwksCache;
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

  function post(path: string, body: unknown, from = ip): request.Test {
    return request(baseUrl)
      .post(path)
      .set(CLIENT_IP_HEADER, from)
      .set(PROXY_SECRET_HEADER, PROXY_SECRET)
      .send(body as object);
  }

  function signup(over: Record<string, unknown> = {}): request.Test {
    return post("/v1/auth/password/signup", {
      email,
      password: PASSWORD,
      role: "TALENT",
      consent: CONSENT,
      ...over,
    });
  }

  const login = (address = email, password = PASSWORD, from = ip) =>
    post("/v1/auth/password/login", { email: address, password }, from);
  const forgot = (address = email, from = ip) =>
    post("/v1/auth/password/forgot", { email: address }, from);
  // UX phase B1: the code emailed by forgot; resetWithLink is a link emailed
  // before codes replaced links.
  const reset = (
    code: string,
    newPassword: string,
    from = ip,
    address = email,
  ) =>
    post(
      "/v1/auth/password/reset",
      { email: address, code, newPassword },
      from,
    );
  const resetWithLink = (token: string, password: string, from = ip) =>
    post("/v1/auth/password/reset", { token, password }, from);
  const resetCodeOf = (address = email) =>
    ctx.email.lastAccountCodeFor(address, "PASSWORD_RESET");
  const refresh = (refreshToken: string) =>
    post("/v1/auth/refresh", { refreshToken });
  const authed = (bearer: string) =>
    request(baseUrl)
      .get("/v1/notifications/me/unread-count")
      .set("Authorization", `Bearer ${bearer}`);

  async function apple(
    args: {
      subject: string;
      email?: string | null;
      emailVerified?: boolean | string;
      rawNonce?: string;
      tokenNonce?: string;
      audience?: string;
      issuedAt?: number;
      expiresAt?: number;
      key?: SigningKey;
    },
    body: Record<string, unknown> = {},
  ): Promise<request.Response> {
    const rawNonce = args.rawNonce ?? "raw-nonce-apple";
    const identityToken = await appleToken(args.key ?? appleKey, {
      subject: args.subject,
      rawNonce: args.tokenNonce ?? rawNonce,
      email: args.email,
      emailVerified: args.emailVerified ?? (args.email ? "true" : undefined),
      audience: args.audience,
      issuedAt: args.issuedAt,
      expiresAt: args.expiresAt,
    });
    return post("/v1/auth/apple", {
      identityToken,
      rawNonce,
      intent: "signin",
      ...body,
    });
  }

  async function google(
    args: {
      subject: string;
      email?: string | null;
      emailVerified?: boolean;
      tokenRawNonce?: string;
      /** A nonce put in the token as is, like Google Sign-In for iOS's own. */
      tokenNonce?: string;
      issuer?: string;
      /** Workspace domain; by default the email's own (null: none). */
      hd?: string | null;
    },
    body: Record<string, unknown> = {},
  ): Promise<request.Response> {
    const hd =
      args.hd === null
        ? undefined
        : (args.hd ?? (args.email ? args.email.split("@")[1] : undefined));
    const idToken = await googleToken(googleKey, {
      subject: args.subject,
      email: args.email,
      emailVerified: args.emailVerified ?? (args.email ? true : undefined),
      rawNonce: args.tokenRawNonce,
      nonce: args.tokenNonce,
      issuer: args.issuer,
      hd,
    });
    return post("/v1/auth/google", { idToken, intent: "signin", ...body });
  }

  /** An account as the email-code door leaves it: proven, role confirmed. */
  function emailCodeAccount(over: Partial<User> = {}): Promise<User> {
    return prisma.user.create({
      data: {
        email,
        role: "TALENT",
        accountType: "ADULT_TALENT",
        roleConfirmedAt: new Date("2026-10-01T00:00:00Z"),
        emailVerifiedAt: new Date("2026-10-01T00:00:00Z"),
        fullName: "Code Person",
        locale: "ar",
        ...over,
      } as never,
    });
  }

  async function adminAccount(): Promise<User> {
    return prisma.user.create({
      data: {
        email,
        role: "ADMIN",
        fullName: "Ops",
        passwordHash: await hashPassword(PASSWORD),
        emailVerifiedAt: new Date(),
      },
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

  const userOf = (address = email) =>
    prisma.user.findUniqueOrThrow({
      where: { email: address },
      include: { authIdentities: true, consents: true },
    });

  /** What an error answer says, without its per-request fields. */
  const said = (res: request.Response) => ({
    status: res.status,
    code: res.body.code,
    title: res.body.title,
    detail: res.body.detail,
    params: res.body.params,
  });

  // ===========================================================================
  // POST /v1/auth/password/signup
  // ===========================================================================

  describe("password sign-up", () => {
    it("creates a talent with its role confirmed and signs it in", async () => {
      const res = await signup().expect(200);
      const pair = res.body as TokenPair;

      expect(pair.accessToken).toEqual(expect.any(String));
      expect(pair.refreshToken).toEqual(expect.any(String));
      expect(pair.isNewAccount).toBe(true);
      expect(pair.user).toEqual({
        id: expect.any(String),
        role: "TALENT",
        roleConfirmed: true,
        locale: "en",
        fullName: null,
        email,
        emailVerified: false,
        // UX phase B4: every new account starts on FREE.
        plan: "FREE",
        planChangedAt: null,
      });
      const user = await userOf();
      expect(user.emailVerifiedAt).toBeNull();
      expect(user.passwordHash).toMatch(/^scrypt\$65536\$8\$2\$/);
      expect(user.passwordHash).not.toContain(PASSWORD);
      expect(user.accountType).toBe("ADULT_TALENT");
      expect(user.consents.map((c) => c.doc).sort()).toEqual([
        "PRIVACY",
        "TERMS",
      ]);
      await authed(pair.accessToken).expect(200);
    });

    it("creates a producer, and a producer never needs a referral code", async () => {
      await fx.setSwitch({ talentReferralRequired: true });
      const res = await signup({ role: "PRODUCER" }).expect(200);
      expect(res.body.user).toMatchObject({
        role: "PRODUCER",
        roleConfirmed: true,
      });
      expect((await userOf()).accountType).toBe("AGENT_CLIENT");
    });

    it("normalises the email: another spelling of a used address is EMAIL_IN_USE", async () => {
      await signup().expect(200);
      const res = await signup({ email: `  ${email.toUpperCase()} ` });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("EMAIL_IN_USE");
    });

    it.each([
      ["an email-code account", () => emailCodeAccount()],
      ["an admin", () => adminAccount()],
      ["a deleted account", () => emailCodeAccount({ deletedAt: new Date() })],
    ])("answers 409 EMAIL_IN_USE for %s's email", async (_, make) => {
      await make();
      const res = await signup().expect(409);
      expect(res.body.code).toBe("EMAIL_IN_USE");
    });

    it.each([
      ["short1", "TOO_SHORT"],
      ["x".repeat(129), "TOO_LONG"],
      [" ".repeat(10), "BLANK"],
    ])(
      "answers 400 WEAK_PASSWORD for %j (%s) and creates nothing",
      async (password, reason) => {
        const res = await signup({ password }).expect(400);
        expect(res.body.code).toBe("WEAK_PASSWORD");
        expect(res.body.params).toEqual({
          reason,
          minLength: 8,
          maxLength: 128,
        });
        expect(await prisma.user.count({ where: { email } })).toBe(0);
      },
    );

    it("takes a password of exactly 128 characters, counted as characters", async () => {
      await signup({ password: "ب".repeat(128) }).expect(200);
      await login(email, "ب".repeat(128)).expect(200);
    });

    it("answers 400 VALIDATION_FAILED without consent or with the ADMIN role", async () => {
      expect((await signup({ consent: undefined }).expect(400)).body.code).toBe(
        "VALIDATION_FAILED",
      );
      expect((await signup({ role: "ADMIN" }).expect(400)).body.code).toBe(
        "VALIDATION_FAILED",
      );
    });

    it("UX phase B1: without a role, creates an account with no type that must verify its email", async () => {
      const res = await signup({ role: undefined }).expect(200);
      expect(res.body.isNewAccount).toBe(true);
      expect(res.body.user).toMatchObject({
        role: "TALENT",
        roleConfirmed: false,
        emailVerified: false,
      });
      expect(await userOf()).toMatchObject({
        roleConfirmedAt: null,
        accountType: null,
        emailVerificationRequired: true,
      });
      // Signing in later says the same until the type is chosen.
      const again = await login().expect(200);
      expect(again.body.user.roleConfirmed).toBe(false);
    });

    it("UX phase B1: records the age tick with the terms when sent", async () => {
      await signup({
        role: undefined,
        consent: { ...CONSENT, ageConfirmationVersion: "2026-12-21" },
      }).expect(200);
      const docs = (await userOf()).consents.map((c) => [c.doc, c.version]);
      expect(docs.sort()).toEqual(
        [
          ["PRIVACY", LEGAL_DOC_VERSIONS.PRIVACY],
          ["SIGNUP_AGE_CONFIRMATION", "2026-12-21"],
          ["TERMS", LEGAL_DOC_VERSIONS.TERMS],
        ].sort(),
      );
      const unknown = await signup({
        email: fx.email(),
        consent: { ...CONSENT, ageConfirmationVersion: "1999-01-01" },
      }).expect(400);
      expect(unknown.body.code).toBe("CONSENT_VERSION_UNKNOWN");
    });

    describe("referral rules, as POST /v1/auth/role", () => {
      beforeEach(() => fx.setSwitch({ talentReferralRequired: true }));

      it("UX phase B1: a sign-up without a role ignores the code; account-type TALENT takes it", async () => {
        const owner = await fx.talent("Inviter");
        const code = await fx.personalCode(owner.id, nextCode());
        const res = await signup({
          role: undefined,
          referralCode: code.code,
        }).expect(200);
        expect(
          await prisma.referralRedemption.count({
            where: { userId: res.body.user.id },
          }),
        ).toBe(0);

        const choose = (body: Record<string, unknown>) =>
          post("/v1/auth/account-type", body).set(
            "Authorization",
            `Bearer ${res.body.accessToken}`,
          );
        expect((await choose({ type: "TALENT" }).expect(400)).body.code).toBe(
          "REFERRAL_CODE_REQUIRED",
        );
        expect(
          (
            await choose({ type: "TALENT", referralCode: "NOPE-0000" }).expect(
              400,
            )
          ).body.code,
        ).toBe("REFERRAL_CODE_INVALID");
        expect((await userOf()).roleConfirmedAt).toBeNull();

        const typed = await choose({
          type: "TALENT",
          referralCode: code.code,
        }).expect(200);
        expect(typed.body.user.roleConfirmed).toBe(true);
        expect(
          await prisma.referralRedemption.count({
            where: { userId: res.body.user.id, codeId: code.id },
          }),
        ).toBe(1);
        // Choosing again is a no-op: no second seat.
        await post("/v1/auth/account-type", {
          type: "TALENT",
          referralCode: code.code,
        })
          .set("Authorization", `Bearer ${typed.body.accessToken}`)
          .expect(200);
        const used = await prisma.referralCode.findUniqueOrThrow({
          where: { id: code.id },
        });
        expect(used.usesCount).toBe(1);
      });

      it("refuses a talent without a code (REFERRAL_CODE_REQUIRED) and leaves the email free", async () => {
        const res = await signup().expect(400);
        expect(res.body.code).toBe("REFERRAL_CODE_REQUIRED");
        expect(await prisma.user.count({ where: { email } })).toBe(0);

        const owner = await fx.talent("Inviter");
        const code = await fx.personalCode(owner.id, nextCode());
        const ok = await signup({ referralCode: code.code }).expect(200);
        expect(ok.body.user.roleConfirmed).toBe(true);
        expect(
          await prisma.referralRedemption.count({
            where: { userId: ok.body.user.id, codeId: code.id },
          }),
        ).toBe(1);
        const used = await prisma.referralCode.findUniqueOrThrow({
          where: { id: code.id },
        });
        expect(used.usesCount).toBe(1);
      });

      it("refuses an unusable code with REFERRAL_CODE_INVALID and its reason", async () => {
        const res = await signup({ referralCode: "NOPE-0000" }).expect(400);
        expect(res.body.code).toBe("REFERRAL_CODE_INVALID");
        expect(res.body.params).toMatchObject({ reason: "NOT_FOUND" });
        expect(res.body.details).toMatchObject({ reason: "NOT_FOUND" });
        expect(await prisma.user.count({ where: { email } })).toBe(0);
      });

      it("takes a campaign code's seat (an account not created yet owns no code)", async () => {
        const campaign = await prisma.referralCode.create({
          data: { code: nextCode(), kind: "CAMPAIGN", label: "x", maxUses: 3 },
        });
        try {
          const ok = await signup({ referralCode: campaign.code }).expect(200);
          expect(
            await prisma.referralRedemption.count({
              where: { userId: ok.body.user.id, codeId: campaign.id },
            }),
          ).toBe(1);
        } finally {
          await prisma.referralRedemption.deleteMany({
            where: { codeId: campaign.id },
          });
          await prisma.user.updateMany({
            where: { referralCodeId: campaign.id },
            data: { referralCodeId: null },
          });
          await prisma.referralCode.delete({ where: { id: campaign.id } });
        }
      });

      it("refuses a disposable address with EMAIL_NOT_ALLOWED", async () => {
        const owner = await fx.talent("Inviter");
        const code = await fx.personalCode(owner.id, nextCode());
        const res = await signup({
          email: `${PREFIX}disp@mailinator.com`,
          referralCode: code.code,
        }).expect(400);
        expect(res.body.code).toBe("EMAIL_NOT_ALLOWED");
      });
    });

    it("is limited per IP", async () => {
      await fillBucket(
        `${RATE_LIMIT_SCOPES.SIGNUP_IP}:${ip}`,
        SIGNUP_PER_IP_PER_HOUR,
      );
      expectTooMany(await signup());
      expect(await prisma.user.count({ where: { email } })).toBe(0);
    });
  });

  // ===========================================================================
  // POST /v1/auth/password/login
  // ===========================================================================

  describe("password login", () => {
    it("signs in with the right password: same pair, isNewAccount false, fullName", async () => {
      await signup().expect(200);
      await prisma.user.update({
        where: { email },
        data: { fullName: "Mona Zaki" },
      });

      const res = await login().expect(200);
      expect(res.body.isNewAccount).toBe(false);
      expect(res.body.user).toMatchObject({
        role: "TALENT",
        roleConfirmed: true,
        fullName: "Mona Zaki",
      });
    });

    it("gives one 401 INVALID_CREDENTIALS answer for a wrong password, an unknown email, an account without a password, an Apple/Google-only account and an admin", async () => {
      await signup().expect(200);
      const wrong = said(await login(email, "wrong password"));

      const unknown = said(await login(`${PREFIX}nobody@example.test`));

      const codeOnly = fx.email();
      await prisma.user.create({
        data: {
          email: codeOnly,
          role: "TALENT",
          emailVerifiedAt: new Date(),
          roleConfirmedAt: new Date(),
        },
      });
      const noPassword = said(await login(codeOnly));

      const socialOnly = fx.email();
      await prisma.user.create({
        data: {
          email: socialOnly,
          role: "TALENT",
          emailVerifiedAt: new Date(),
          authIdentities: {
            create: { provider: "APPLE", subject: nextSub("a") },
          },
        },
      });
      const social = said(await login(socialOnly));

      const adminEmail = fx.email();
      await prisma.user.create({
        data: {
          email: adminEmail,
          role: "ADMIN",
          passwordHash: await hashPassword(PASSWORD),
        },
      });
      const admin = said(await login(adminEmail));

      expect(wrong).toEqual({
        status: 401,
        code: "INVALID_CREDENTIALS",
        title: expect.any(String),
        detail: expect.any(String),
        params: undefined,
      });
      for (const answer of [unknown, noPassword, social, admin]) {
        expect(answer).toEqual(wrong);
      }
    });

    it("tells a deleted account it is locked only for its right password", async () => {
      await signup().expect(200);
      await prisma.user.update({
        where: { email },
        data: { deletedAt: pastRestoreWeek() },
      });
      expect((await login().expect(403)).body.code).toBe("ACCOUNT_LOCKED");
      expect((await login(email, "wrong password")).body.code).toBe(
        "INVALID_CREDENTIALS",
      );
    });

    it("signs a suspended account in; its writes are refused as on the code door", async () => {
      await signup().expect(200);
      await prisma.user.update({
        where: { email },
        data: { suspendedAt: new Date(), suspensionReason: "Spam" },
      });
      const res = await login().expect(200);
      const write = await request(baseUrl)
        .patch("/v1/me")
        .set("Authorization", `Bearer ${res.body.accessToken}`)
        .send({ fullName: "Mona Zaki" })
        .expect(403);
      expect(write.body.code).toBe("ACCOUNT_SUSPENDED");
    });

    it("counts failed logins per email and then refuses even the right password", async () => {
      await signup().expect(200);
      await login(email, "wrong password").expect(401);
      const key = `${RATE_LIMIT_SCOPES.LOGIN_EMAIL}:${email}`;
      expect(
        (await prisma.authRateLimit.findUniqueOrThrow({ where: { key } }))
          .count,
      ).toBe(1);
      // A right password does not count.
      await login().expect(200);
      expect(
        (await prisma.authRateLimit.findUniqueOrThrow({ where: { key } }))
          .count,
      ).toBe(1);

      await fillBucket(key, LOGIN_FAILURES_PER_EMAIL_PER_HOUR);
      expectTooMany(await login());
    });

    it("is limited per IP", async () => {
      await signup().expect(200);
      await fillBucket(
        `${RATE_LIMIT_SCOPES.LOGIN_IP}:${ip}`,
        LOGIN_PER_IP_PER_HOUR,
      );
      expectTooMany(await login());
    });
  });

  // ===========================================================================
  // POST /v1/auth/password/forgot + /reset
  // ===========================================================================

  describe("forgot password and reset (UX phase B1: by 6-digit code)", () => {
    async function codeFor(address = email): Promise<string> {
      await forgot(address).expect(204);
      return resetCodeOf(address);
    }

    /** A code that is not `code`. */
    const otherThan = (code: string) =>
      code === "000000" ? "000001" : "000000";

    it("emails a 6-digit code valid for 15 minutes, storing only its HMAC, and no link", async () => {
      await signup().expect(200);
      await forgot().expect(204);

      const [mail] = ctx.email.accountCodesFor(email, "PASSWORD_RESET");
      expect(mail).toMatchObject({
        to: email,
        purpose: "PASSWORD_RESET",
        expiresInMinutes: 15,
      });
      expect(mail.code).toMatch(/^\d{6}$/);
      const user = await userOf();
      const row = await prisma.accountCode.findUniqueOrThrow({
        where: {
          userId_purpose: { userId: user.id, purpose: "PASSWORD_RESET" },
        },
      });
      expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.codeHash).not.toContain(mail.code);
      expect(row.attempts).toBe(0);
      const lifetime = row.expiresAt.getTime() - row.createdAt.getTime();
      expect(Math.abs(lifetime - 15 * 60 * 1000)).toBeLessThan(5_000);
      expect(
        await prisma.passwordResetToken.count({ where: { userId: user.id } }),
      ).toBe(0);
    });

    it("writes the email in the account's own language", async () => {
      await emailCodeAccount({ locale: "ar" });
      await post("/v1/auth/password/forgot", { email, locale: "en" }).expect(
        204,
      );
      expect(ctx.email.accountCodesFor(email, "PASSWORD_RESET")[0].locale).toBe(
        "ar",
      );
    });

    it("sets the password, proves the address, ends every old session and signs in", async () => {
      const first = (await signup().expect(200)).body as TokenPair;
      expect(first.user.emailVerified).toBe(false);
      const code = await codeFor();

      const res = await reset(code, "a brand new password").expect(200);
      expect(res.body.isNewAccount).toBe(false);
      expect(res.body.user.roleConfirmed).toBe(true);
      expect(res.body.user.emailVerified).toBe(true);

      // Old sessions are gone, access token included.
      expect((await refresh(first.refreshToken)).status).toBe(401);
      await authed(first.accessToken).expect(401);
      // The new one works.
      await authed(res.body.accessToken).expect(200);

      await login(email, PASSWORD).expect(401);
      await login(email, "a brand new password").expect(200);
      expect((await userOf()).emailVerifiedAt).not.toBeNull();
      // Used once.
      expect(
        (await reset(code, "another new password").expect(400)).body.code,
      ).toBe("RESET_CODE_INVALID");
    });

    it("lets an email-code account set its first password", async () => {
      const before = await emailCodeAccount();
      const code = await codeFor();
      await reset(code, "first password ever").expect(200);
      const after = await userOf();
      expect(after.passwordHash).toMatch(/^scrypt\$/);
      expect(after.emailVerifiedAt).toEqual(before.emailVerifiedAt);
      await login(email, "first password ever").expect(200);
    });

    it("accepts the code in Arabic-Indic digits", async () => {
      await signup().expect(200);
      const code = await codeFor();
      const arabic = code.replace(/\d/g, (d) =>
        String.fromCharCode(0x0660 + Number(d)),
      );
      await reset(` ${arabic} `, "a brand new password").expect(200);
    });

    it("answers one RESET_CODE_INVALID for a wrong, replaced or expired code and for an address without a code", async () => {
      await signup().expect(200);
      const older = await codeFor();
      const newer = await codeFor();
      const answers: request.Response[] = [];
      answers.push(await reset(otherThan(newer), "another password 1"));
      if (older !== newer) {
        answers.push(await reset(older, "another password 1"));
      }
      // An address with no account at all, and one without a code.
      answers.push(await reset(newer, "another password 1", ip, fx.email()));
      await emailCodeAccount({ email: fx.email() } as Partial<User>);

      const user = await userOf();
      await prisma.accountCode.update({
        where: {
          userId_purpose: { userId: user.id, purpose: "PASSWORD_RESET" },
        },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      answers.push(await reset(newer, "another password 1"));

      const first = said(answers[0]);
      expect(first).toMatchObject({ status: 400, code: "RESET_CODE_INVALID" });
      for (const res of answers) expect(said(res)).toEqual(first);
      // The expired code was dropped.
      expect(
        await prisma.accountCode.count({ where: { userId: user.id } }),
      ).toBe(0);
    });

    it("drops the code after 5 wrong attempts: the right one no longer works", async () => {
      await signup().expect(200);
      const code = await codeFor();
      for (let i = 0; i < 5; i += 1) {
        expect(
          (await reset(otherThan(code), "a fine password").expect(400)).body
            .code,
        ).toBe("RESET_CODE_INVALID");
      }
      expect((await reset(code, "a fine password").expect(400)).body.code).toBe(
        "RESET_CODE_INVALID",
      );
      const user = await userOf();
      expect(
        await prisma.accountCode.count({ where: { userId: user.id } }),
      ).toBe(0);
      // A new code works again.
      await reset(await codeFor(), "a fine password").expect(200);
    });

    it("answers WEAK_PASSWORD first: no attempt is spent and the code stays usable", async () => {
      await signup().expect(200);
      const code = await codeFor();
      const weak = await reset(otherThan(code), "x".repeat(129)).expect(400);
      expect(weak.body.code).toBe("WEAK_PASSWORD");
      expect(weak.body.params.reason).toBe("TOO_LONG");
      const user = await userOf();
      const row = await prisma.accountCode.findFirstOrThrow({
        where: { userId: user.id },
      });
      expect(row.attempts).toBe(0);
      await reset(code, "a fine password").expect(200);
    });

    it("lets exactly one of two parallel resets with one code through", async () => {
      await signup().expect(200);
      const code = await codeFor();
      const answers = await Promise.all([
        reset(code, "parallel password 1"),
        reset(code, "parallel password 2"),
      ]);
      expect(answers.map((r) => r.status).sort()).toEqual([200, 400]);
    });

    it.each([
      ["an unknown email", async () => undefined],
      ["an admin", () => adminAccount()],
      ["a deleted account", () => emailCodeAccount({ deletedAt: new Date() })],
      [
        "an Apple/Google-only account",
        async () => {
          const now = new Date();
          await prisma.user.create({
            data: {
              email,
              role: "TALENT",
              emailVerifiedAt: now,
              authIdentities: {
                create: {
                  provider: "GOOGLE",
                  subject: nextSub("g"),
                  createdAt: now,
                },
              },
            },
          });
        },
      ],
    ])("answers 204 and sends nothing for %s", async (_, make) => {
      await make();
      await forgot().expect(204);
      expect(ctx.email.accountCodesFor(email, "PASSWORD_RESET")).toHaveLength(
        0,
      );
      expect(
        await prisma.accountCode.count({ where: { user: { email } } }),
      ).toBe(0);
    });

    it("refuses an admin's code (RESET_CODE_INVALID) even if one exists", async () => {
      const admin = await adminAccount();
      const codes = ctx.app.get(AccountCodeService);
      await codes.send({ id: admin.id, email, locale: "en" }, "PASSWORD_RESET");
      const code = resetCodeOf();
      expect(
        (await reset(code, "new admin password").expect(400)).body.code,
      ).toBe("RESET_CODE_INVALID");
    });

    it("uses up a deleted account's code and answers ACCOUNT_LOCKED", async () => {
      await signup().expect(200);
      const code = await codeFor();
      await prisma.user.update({
        where: { email },
        data: { deletedAt: pastRestoreWeek() },
      });
      expect((await reset(code, "a new password").expect(403)).body.code).toBe(
        "ACCOUNT_LOCKED",
      );
      expect((await reset(code, "a new password").expect(400)).body.code).toBe(
        "RESET_CODE_INVALID",
      );
    });

    it("still answers 204 when the email fails, and keeps no code", async () => {
      await signup().expect(200);
      ctx.email.failNext();
      await forgot().expect(204);
      expect(
        await prisma.accountCode.count({ where: { user: { email } } }),
      ).toBe(0);
    });

    it("limits forgot per email and per IP, and reset per IP", async () => {
      await signup().expect(200);
      await fillBucket(
        `${RATE_LIMIT_SCOPES.FORGOT_EMAIL}:${email}`,
        FORGOT_PER_EMAIL_PER_HOUR,
      );
      expectTooMany(await forgot());

      const other = fx.email();
      await fillBucket(
        `${RATE_LIMIT_SCOPES.FORGOT_IP}:${ip}`,
        FORGOT_PER_IP_PER_HOUR,
      );
      expectTooMany(await forgot(other));

      await fillBucket(
        `${RATE_LIMIT_SCOPES.RESET_IP}:${ip}`,
        RESET_PER_IP_PER_HOUR,
      );
      expectTooMany(await reset("123456", "a new password"));
      expectTooMany(await resetWithLink("x".repeat(43), "a new password"));
    });

    it("the hourly auth sweep deletes expired codes", async () => {
      const user = await emailCodeAccount();
      await prisma.accountCode.createMany({
        data: [
          {
            userId: user.id,
            purpose: "PASSWORD_RESET",
            codeHash: "stale",
            expiresAt: new Date(Date.now() - 1000),
          },
          {
            userId: user.id,
            purpose: "EMAIL_VERIFICATION",
            codeHash: "live",
            expiresAt: new Date(Date.now() + 60_000),
          },
        ],
      });

      await ctx.app
        .get(CronDispatcher)
        .run(CRON_JOB_NAMES.AUTH_RATE_LIMIT_SWEEP);

      const left = await prisma.accountCode.findMany({
        where: { userId: user.id },
        select: { purpose: true },
      });
      expect(left).toEqual([{ purpose: "EMAIL_VERIFICATION" }]);
    });

    describe("a link emailed before codes (until it expires)", () => {
      async function legacyLink(
        userId: string,
        expiresAt = new Date(Date.now() + 30 * 60 * 1000),
      ): Promise<string> {
        const token = `legacy-${PREFIX}${++codeSeq}-${"x".repeat(20)}`;
        await prisma.passwordResetToken.create({
          data: { userId, tokenHash: hashResetToken(token), expiresAt },
        });
        return token;
      }

      it("still resets, ends every session, and kills a code sent since", async () => {
        const first = (await signup().expect(200)).body as TokenPair;
        const user = await userOf();
        const token = await legacyLink(user.id);
        const code = await codeFor();

        const res = await resetWithLink(token, "a brand new password").expect(
          200,
        );
        expect(res.body.user.emailVerified).toBe(true);
        expect((await refresh(first.refreshToken)).status).toBe(401);
        await login(email, "a brand new password").expect(200);
        expect(
          (await reset(code, "another password").expect(400)).body.code,
        ).toBe("RESET_CODE_INVALID");
      });

      it("answers as before: INVALID once used or unknown, EXPIRED past its time, WEAK_PASSWORD keeps it", async () => {
        await signup().expect(200);
        const user = await userOf();
        const token = await legacyLink(user.id);
        const weak = await resetWithLink(token, "short").expect(400);
        expect(weak.body.code).toBe("WEAK_PASSWORD");
        await resetWithLink(token, "a fine password").expect(200);
        for (const t of [token, "y".repeat(43)]) {
          expect(
            (await resetWithLink(t, "a fine password 2").expect(400)).body.code,
          ).toBe("RESET_TOKEN_INVALID");
        }
        const expired = await legacyLink(user.id, new Date(Date.now() - 1000));
        expect(
          (await resetWithLink(expired, "a fine password 3").expect(400)).body
            .code,
        ).toBe("RESET_TOKEN_EXPIRED");
      });

      it("a code reset uses up every outstanding link", async () => {
        await signup().expect(200);
        const user = await userOf();
        const token = await legacyLink(user.id);
        await reset(await codeFor(), "a brand new password").expect(200);
        expect(
          (await resetWithLink(token, "another password").expect(400)).body
            .code,
        ).toBe("RESET_TOKEN_INVALID");
      });

      it("a body that is neither shape is VALIDATION_FAILED", async () => {
        for (const body of [
          { email, code: "123456" },
          { token: "x".repeat(43) },
          { email, newPassword: "a fine password" },
        ]) {
          const res = await post("/v1/auth/password/reset", body).expect(400);
          expect(res.body.code).toBe("VALIDATION_FAILED");
        }
      });
    });
  });

  // ===========================================================================
  // POST /v1/auth/apple
  // ===========================================================================

  describe("Sign in with Apple", () => {
    it("creates an account on sign-up, with Apple's first-time name, then signs it in", async () => {
      const subject = nextSub("apple");
      const created = await apple(
        { subject, email },
        {
          intent: "signup",
          role: "TALENT",
          consent: CONSENT,
          fullName: { givenName: "Mona", familyName: "Zaki" },
        },
      );
      expect(created.status).toBe(200);
      expect(created.body.isNewAccount).toBe(true);
      expect(created.body.user).toEqual({
        id: expect.any(String),
        role: "TALENT",
        roleConfirmed: true,
        locale: "en",
        fullName: "Mona Zaki",
        email,
        emailVerified: true,
        // UX phase B4: every new account starts on FREE.
        plan: "FREE",
        planChangedAt: null,
      });
      const user = await userOf();
      expect(user.emailVerifiedAt).not.toBeNull();
      expect(user.passwordHash).toBeNull();
      expect(user.authIdentities).toEqual([
        expect.objectContaining({
          provider: "APPLE",
          subject,
          email,
          emailVerified: true,
          isPrivateRelay: false,
        }),
      ]);

      // Later: signin, and signup again, sign the same account in.
      for (const intent of ["signin", "signup"]) {
        const again = await apple(
          { subject, email: null },
          { intent, fullName: { givenName: "Other", familyName: "Name" } },
        );
        expect(again.status).toBe(200);
        expect(again.body.isNewAccount).toBe(false);
        expect(again.body.user.id).toBe(created.body.user.id);
        expect(again.body.user.fullName).toBe("Mona Zaki");
      }
    });

    it("takes Apple's first-time name as one string, as app build 21 sends it", async () => {
      const subject = nextSub("apple");
      const created = await apple(
        { subject, email },
        { intent: "signup", consent: CONSENT, fullName: " Mona  Zaki " },
      );
      expect(created.status).toBe(200);
      expect(created.body.isNewAccount).toBe(true);
      expect(created.body.user.fullName).toBe("Mona Zaki");

      // A string that is no usable name is dropped; the sign-in goes on.
      const again = await apple(
        { subject, email: null },
        { intent: "signin", fullName: "M" },
      );
      expect(again.status).toBe(200);
      expect(again.body.user.fullName).toBe("Mona Zaki");

      // Only absurd lengths are refused, as before for the parts.
      const tooLong = await apple(
        { subject, email: null },
        { intent: "signin", fullName: "x".repeat(401) },
      );
      expect(tooLong.status).toBe(400);
      expect(tooLong.body.code).toBe("VALIDATION_FAILED");
    });

    it("accepts the dev bundle id as audience", async () => {
      const res = await apple(
        {
          subject: nextSub("apple"),
          email,
          audience: TEST_APPLE_DEV_CLIENT_ID,
        },
        { intent: "signup", role: "PRODUCER", consent: CONSENT },
      );
      expect(res.status).toBe(200);
      expect(res.body.user.role).toBe("PRODUCER");
    });

    it("answers 404 ACCOUNT_NOT_FOUND on sign-in with no account", async () => {
      const res = await apple({ subject: nextSub("apple"), email });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("ACCOUNT_NOT_FOUND");
      expect(await prisma.user.count({ where: { email } })).toBe(0);
    });

    it("needs consent to create an account (400 VALIDATION_FAILED)", async () => {
      const noConsent = await apple(
        { subject: nextSub("apple"), email },
        { intent: "signup", role: "TALENT" },
      );
      expect(noConsent.status).toBe(400);
      expect(noConsent.body.code).toBe("VALIDATION_FAILED");
      expect(noConsent.body.params).toEqual({ field: "consent" });
      expect(await prisma.user.count({ where: { email } })).toBe(0);
    });

    it("UX phase B1: a first sign-up without a role creates a proven account with no type yet", async () => {
      const subject = nextSub("apple");
      const created = await apple(
        { subject, email },
        { intent: "signup", consent: CONSENT },
      );
      expect(created.status).toBe(200);
      expect(created.body.isNewAccount).toBe(true);
      expect(created.body.user).toMatchObject({
        role: "TALENT",
        roleConfirmed: false,
        emailVerified: true,
      });
      const user = await userOf();
      expect(user).toMatchObject({
        roleConfirmedAt: null,
        accountType: null,
        emailVerificationRequired: false,
      });
      await post("/v1/talents/me", {})
        .set("Authorization", `Bearer ${created.body.accessToken}`)
        .expect(403)
        .expect((res) => expect(res.body.code).toBe("ACCOUNT_TYPE_REQUIRED"));

      // Signing in again before choosing still says "no type".
      const again = await apple({ subject, email: null });
      expect(again.body.user.roleConfirmed).toBe(false);

      const typed = await post("/v1/auth/account-type", {
        type: "PRODUCER",
      })
        .set("Authorization", `Bearer ${again.body.accessToken}`)
        .expect(200);
      expect(typed.body.user).toMatchObject({
        role: "PRODUCER",
        roleConfirmed: true,
      });
      expect(await userOf()).toMatchObject({ accountType: "AGENT_CLIENT" });
    });

    it("links silently to the account with that verified email, changing nothing on it", async () => {
      const before = await emailCodeAccount();
      const res = await apple(
        { subject: nextSub("apple"), email },
        {
          intent: "signup",
          role: "PRODUCER",
          consent: CONSENT,
          fullName: { givenName: "Someone", familyName: "Else" },
        },
      );
      expect(res.status).toBe(200);
      expect(res.body.isNewAccount).toBe(false);
      expect(res.body.user.id).toBe(before.id);
      const after = await userOf();
      expect(after).toMatchObject({
        role: before.role,
        accountType: before.accountType,
        roleConfirmedAt: before.roleConfirmedAt,
        fullName: "Code Person",
        emailVerifiedAt: before.emailVerifiedAt,
      });
      expect(after.authIdentities).toHaveLength(1);
    });

    it("fills a missing name from Apple's first-time name, and only a missing one", async () => {
      await emailCodeAccount({ fullName: null });
      const res = await apple(
        { subject: nextSub("apple"), email },
        { fullName: { givenName: "Mona", familyName: "Zaki" } },
      );
      expect(res.body.user.fullName).toBe("Mona Zaki");
      expect((await userOf()).fullName).toBe("Mona Zaki");
    });

    it("does not match a Hide My Email relay address to a round-3 account (ACCOUNT_NOT_FOUND)", async () => {
      await emailCodeAccount();
      const relay = `${PREFIX}x@privaterelay.appleid.com`;
      const res = await apple({ subject: nextSub("apple"), email: relay });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("ACCOUNT_NOT_FOUND");
      expect((await userOf()).authIdentities).toHaveLength(0);
    });

    it("pre-account-takeover guard: a verified Apple sign-in clears a password set on an unproven address and ends its sessions", async () => {
      // Someone else signed up with the victim's address and a password.
      const squatter = (await signup().expect(200)).body as TokenPair;

      const res = await apple({ subject: nextSub("apple"), email });
      expect(res.status).toBe(200);
      expect(res.body.user.id).toBe(squatter.user.id);

      const after = await userOf();
      expect(after.passwordHash).toBeNull();
      expect(after.emailVerifiedAt).not.toBeNull();
      expect((await refresh(squatter.refreshToken)).status).toBe(401);
      await authed(squatter.accessToken).expect(401);
      expect((await login()).body.code).toBe("INVALID_CREDENTIALS");
      // The owner can set a password later through Forgot password?
      // No: the account is Apple-only now, so nothing is sent.
      await forgot().expect(204);
      expect(ctx.email.accountCodesFor(email, "PASSWORD_RESET")).toHaveLength(
        0,
      );
    });

    it("keeps the password of a proven address when linking", async () => {
      await emailCodeAccount({ passwordHash: await hashPassword(PASSWORD) });
      await apple({ subject: nextSub("apple"), email });
      expect((await userOf()).passwordHash).toMatch(/^scrypt\$/);
      await login().expect(200);
    });

    it("never links or creates from an unverified Apple email (409 SOCIAL_EMAIL_UNVERIFIED)", async () => {
      await emailCodeAccount();
      for (const intent of ["signin", "signup"]) {
        const res = await apple(
          { subject: nextSub("apple"), email, emailVerified: "false" },
          { intent, role: "TALENT", consent: CONSENT },
        );
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("SOCIAL_EMAIL_UNVERIFIED");
      }
      expect((await userOf()).authIdentities).toHaveLength(0);
    });

    it("never finds, links or signs in an admin", async () => {
      await adminAccount();
      expect((await apple({ subject: nextSub("apple"), email })).status).toBe(
        404,
      );
      const res = await apple(
        { subject: nextSub("apple"), email },
        { intent: "signup", role: "TALENT", consent: CONSENT },
      );
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("EMAIL_IN_USE");
      expect((await userOf()).authIdentities).toHaveLength(0);
    });

    it("answers ACCOUNT_LOCKED for a deleted account, by email or by identity, and links nothing", async () => {
      await emailCodeAccount({ deletedAt: pastRestoreWeek() });
      const byEmail = await apple({ subject: nextSub("apple"), email });
      expect(byEmail.status).toBe(403);
      expect(byEmail.body.code).toBe("ACCOUNT_LOCKED");
      expect((await userOf()).authIdentities).toHaveLength(0);

      const linkedEmail = fx.email();
      const subject = nextSub("apple");
      await prisma.user.create({
        data: {
          email: linkedEmail,
          role: "TALENT",
          deletedAt: pastRestoreWeek(),
          authIdentities: { create: { provider: "APPLE", subject } },
        },
      });
      const byIdentity = await apple({ subject, email: null });
      expect(byIdentity.status).toBe(403);
      expect(byIdentity.body.code).toBe("ACCOUNT_LOCKED");
    });

    it("signs a suspended account in", async () => {
      await emailCodeAccount({ suspendedAt: new Date() });
      expect((await apple({ subject: nextSub("apple"), email })).status).toBe(
        200,
      );
    });

    it("applies the referral rules of POST /v1/auth/role to a new talent", async () => {
      await fx.setSwitch({ talentReferralRequired: true });
      const subject = nextSub("apple");
      const refused = await apple(
        { subject, email },
        { intent: "signup", role: "TALENT", consent: CONSENT },
      );
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe("REFERRAL_CODE_REQUIRED");
      expect(await prisma.user.count({ where: { email } })).toBe(0);

      const owner = await fx.talent("Inviter");
      const code = await fx.personalCode(owner.id, nextCode());
      const ok = await apple(
        { subject, email },
        {
          intent: "signup",
          role: "TALENT",
          consent: CONSENT,
          referralCode: code.code,
        },
      );
      expect(ok.status).toBe(200);
      expect(ok.body.user.roleConfirmed).toBe(true);
    });

    describe("token checks", () => {
      it("refuses a nonce that is not the SHA-256 of rawNonce", async () => {
        const res = await apple({
          subject: nextSub("apple"),
          email,
          tokenNonce: "something else",
        });
        expect(res.status).toBe(401);
        expect(res.body).toMatchObject({
          code: "SOCIAL_TOKEN_INVALID",
          params: { reason: "NONCE_MISMATCH" },
        });
      });

      it("refuses another app's audience and an expired token", async () => {
        const wrongAud = await apple({
          subject: nextSub("apple"),
          audience: "com.example.other",
        });
        expect(wrongAud.status).toBe(401);
        expect(wrongAud.body.params.reason).toBe("INVALID");

        const now = Math.floor(Date.now() / 1000);
        const expired = await apple({
          subject: nextSub("apple"),
          issuedAt: now - 1200,
          expiresAt: now - 600,
        });
        expect(expired.status).toBe(401);
        expect(expired.body.params.reason).toBe("EXPIRED");
      });

      it("picks up a rotated-in key once the cooldown has passed, and not a forged one", async () => {
        // Warm the cache.
        await apple({ subject: nextSub("apple") });
        const fetches = jwks.fetchCount(APPLE_JWKS_URL);

        const rotated = await makeSigningKey(`apple-rotated-${process.pid}`);
        // Not published yet: an unknown kid within the cooldown fetches nothing.
        const early = await apple({ subject: nextSub("apple"), key: rotated });
        expect(early.status).toBe(401);
        expect(jwks.fetchCount(APPLE_JWKS_URL)).toBe(fetches);

        // Apple publishes it; a minute later the unknown kid refetches once.
        jwks.setKeys(APPLE_JWKS_URL, [appleKey, rotated]);
        cache.offsetMs += 61_000;
        const later = await apple(
          { subject: nextSub("apple"), email, key: rotated },
          { intent: "signup", role: "TALENT", consent: CONSENT },
        );
        expect(later.status).toBe(200);
        expect(jwks.fetchCount(APPLE_JWKS_URL)).toBe(fetches + 1);
      });

      it("never calls Google's key set for an Apple token", async () => {
        const before = jwks.fetchCount(GOOGLE_JWKS_URL);
        await apple({ subject: nextSub("apple") });
        expect(jwks.fetchCount(GOOGLE_JWKS_URL)).toBe(before);
      });
    });

    it("is limited per IP", async () => {
      await fillBucket(
        `${RATE_LIMIT_SCOPES.SOCIAL_IP}:${ip}`,
        SOCIAL_PER_IP_PER_HOUR,
      );
      expectTooMany(await apple({ subject: nextSub("apple"), email }));
    });
  });

  // ===========================================================================
  // POST /v1/auth/google
  // ===========================================================================

  describe("Sign in with Google", () => {
    it("UX phase B1: a first sign-up without a role creates an account with no type yet", async () => {
      const created = await google(
        { subject: nextSub("google"), email },
        { intent: "signup", consent: CONSENT },
      );
      expect(created.status).toBe(200);
      expect(created.body.user).toMatchObject({
        roleConfirmed: false,
        emailVerified: true,
      });
      const typed = await post("/v1/auth/account-type", { type: "TALENT" })
        .set("Authorization", `Bearer ${created.body.accessToken}`)
        .expect(200);
      expect(typed.body.user).toMatchObject({
        role: "TALENT",
        roleConfirmed: true,
      });
    });

    it("creates an account without a name, then signs it in", async () => {
      const subject = nextSub("google");
      const created = await google(
        { subject, email },
        { intent: "signup", role: "PRODUCER", consent: CONSENT },
      );
      expect(created.status).toBe(200);
      expect(created.body.isNewAccount).toBe(true);
      expect(created.body.user).toMatchObject({
        role: "PRODUCER",
        roleConfirmed: true,
        fullName: null,
      });
      const again = await google({ subject, email });
      expect(again.status).toBe(200);
      expect(again.body.isNewAccount).toBe(false);
      expect(again.body.user.id).toBe(created.body.user.id);
    });

    it("a named talent signing up through Google as PRODUCER stays a TALENT with the same name", async () => {
      await fx.setSwitch({ talentReferralRequired: true });
      const owner = await fx.talent("Inviter");
      const code = await fx.personalCode(owner.id, nextCode());
      const talent = await signup({ referralCode: code.code }).expect(200);
      await prisma.user.update({
        where: { email },
        data: { fullName: "Mona Zaki", emailVerifiedAt: new Date() },
      });
      const before = await userOf();
      const redemptionBefore =
        await prisma.referralRedemption.findUniqueOrThrow({
          where: { userId: before.id },
        });

      const res = await google(
        { subject: nextSub("google"), email },
        {
          intent: "signup",
          role: "PRODUCER",
          consent: CONSENT,
          referralCode: "OTHER-CODE",
        },
      );

      expect(res.status).toBe(200);
      expect(res.body.isNewAccount).toBe(false);
      expect(res.body.user).toMatchObject({
        id: talent.body.user.id,
        role: "TALENT",
        fullName: "Mona Zaki",
      });
      const after = await userOf();
      expect(after).toMatchObject({
        role: "TALENT",
        accountType: before.accountType,
        roleConfirmedAt: before.roleConfirmedAt,
        fullName: "Mona Zaki",
      });
      expect(
        await prisma.referralRedemption.findUniqueOrThrow({
          where: { userId: before.id },
        }),
      ).toEqual(redemptionBefore);
      // Linked, and the password (proven address) kept.
      expect(after.authIdentities).toHaveLength(1);
      expect(after.passwordHash).toBe(before.passwordHash);
    });

    it("accepts a hashed nonce, and checks it strictly when the app sends rawNonce", async () => {
      const subject = nextSub("google");
      await google(
        { subject, email },
        { intent: "signup", role: "TALENT", consent: CONSENT },
      );
      const ok = await google(
        { subject, tokenRawNonce: "n-1" },
        { rawNonce: "n-1" },
      );
      expect(ok.status).toBe(200);

      const rawOnly = await google({ subject }, { rawNonce: "n-1" });
      const mismatch = await google(
        { subject, tokenRawNonce: "n-1" },
        { rawNonce: "n-2" },
      );
      for (const res of [rawOnly, mismatch]) {
        expect(res.status).toBe(401);
        expect(res.body.params.reason).toBe("NONCE_MISMATCH");
      }
    });

    it("signs in with a token carrying Google Sign-In for iOS's own nonce when the app sends no rawNonce (build 21.1)", async () => {
      const subject = nextSub("google");
      const created = await google(
        { subject, email, tokenNonce: "Zq3v_x7cRkT2pL9wYbN4sA" },
        { intent: "signup", role: "TALENT", consent: CONSENT },
      );
      expect(created.status).toBe(200);
      const again = await google({
        subject,
        tokenNonce: "Kp8_dW2mHq5rT1xVz7nB0c",
      });
      expect(again.status).toBe(200);
      expect(again.body.user.id).toBe(created.body.user.id);
    });

    it("accepts both spellings of Google's issuer", async () => {
      const res = await google(
        { subject: nextSub("google"), email, issuer: "accounts.google.com" },
        { intent: "signup", role: "TALENT", consent: CONSENT },
      );
      expect(res.status).toBe(200);
    });

    it("review 1: never creates an account from an unverified Google email, nor links one (409 SOCIAL_EMAIL_UNVERIFIED)", async () => {
      const created = await google(
        { subject: nextSub("google"), email, emailVerified: false },
        { intent: "signup", role: "TALENT", consent: CONSENT },
      );
      expect(created.status).toBe(409);
      expect(created.body.code).toBe("SOCIAL_EMAIL_UNVERIFIED");
      expect(await prisma.user.count({ where: { email } })).toBe(0);

      await emailCodeAccount();
      const signin = await google({
        subject: nextSub("google"),
        email,
        emailVerified: false,
      });
      expect(signin.status).toBe(409);
      expect(signin.body.code).toBe("SOCIAL_EMAIL_UNVERIFIED");
      expect((await userOf()).authIdentities).toHaveLength(0);
    });

    it("review 1: a token without an email creates nothing (409 SOCIAL_EMAIL_UNVERIFIED)", async () => {
      const google409 = await google(
        { subject: nextSub("google"), email: null },
        { intent: "signup", role: "TALENT", consent: CONSENT },
      );
      const apple409 = await apple(
        { subject: nextSub("apple"), email: null },
        { intent: "signup", role: "TALENT", consent: CONSENT },
      );
      for (const res of [google409, apple409]) {
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("SOCIAL_EMAIL_UNVERIFIED");
      }
    });

    it("review 2: trusts Google's email_verified only for @gmail.com or a matching hd", async () => {
      // A consumer Google account on a non-Gmail address: no hd.
      await emailCodeAccount();
      const consumer = await google({
        subject: nextSub("google"),
        email,
        hd: null,
      });
      expect(consumer.status).toBe(409);
      expect(consumer.body.code).toBe("SOCIAL_EMAIL_UNVERIFIED");
      const otherDomain = await google({
        subject: nextSub("google"),
        email,
        hd: "another.example",
      });
      expect(otherDomain.status).toBe(409);
      expect((await userOf()).authIdentities).toHaveLength(0);

      // The Workspace domain vouches for its own address: linked.
      const workspace = await google({ subject: nextSub("google"), email });
      expect(workspace.status).toBe(200);
      expect((await userOf()).authIdentities).toHaveLength(1);

      // Gmail needs no hd.
      const gmail = `${PREFIX}g${process.pid}-${++subSeq}@gmail.com`;
      const created = await google(
        { subject: nextSub("google"), email: gmail, hd: null },
        { intent: "signup", role: "TALENT", consent: CONSENT },
      );
      expect(created.status).toBe(200);
      expect((await userOf(gmail)).emailVerifiedAt).not.toBeNull();
    });

    it("links Google and Apple to the same account", async () => {
      await emailCodeAccount();
      expect((await google({ subject: nextSub("google"), email })).status).toBe(
        200,
      );
      expect((await apple({ subject: nextSub("apple"), email })).status).toBe(
        200,
      );
      const providers = (await userOf()).authIdentities
        .map((i) => i.provider)
        .sort();
      expect(providers).toEqual(["APPLE", "GOOGLE"]);
    });

    it("refuses garbage and a token for another client", async () => {
      const garbage = await post("/v1/auth/google", {
        idToken: "not-a-jwt",
        intent: "signin",
      });
      expect(garbage.status).toBe(401);
      expect(garbage.body.code).toBe("SOCIAL_TOKEN_INVALID");

      const idToken = await googleToken(googleKey, {
        subject: nextSub("google"),
        audience: "someone-else.apps.googleusercontent.com",
      });
      const other = await post("/v1/auth/google", {
        idToken,
        intent: "signin",
      });
      expect(other.status).toBe(401);
      expect(other.body.params.reason).toBe("INVALID");
    });
  });

  // ===========================================================================
  // OTP door: the takeover guard on the first code proof
  // ===========================================================================

  // ===========================================================================
  // Independent security review (PR #36): reproductions turned into tests.
  // ===========================================================================

  describe("security review", () => {
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms));

    async function waitFor(check: () => boolean, ms: number): Promise<void> {
      const until = Date.now() + ms;
      while (!check()) {
        if (Date.now() > until) throw new Error("condition not met in time");
        await sleep(50);
      }
    }

    /**
     * The state the review found reachable: an account made from a Google
     * token whose email Google did not verify (now refused, so made here
     * directly), with a live session of whoever made it.
     */
    async function squattedByUnverifiedGoogle(
      over: Partial<User> = {},
    ): Promise<{ user: User; subject: string; pair: TokenPair }> {
      const subject = nextSub("google");
      const user = await prisma.user.create({
        data: {
          email,
          role: "TALENT",
          emailVerifiedAt: null,
          ...over,
          authIdentities: {
            create: {
              provider: "GOOGLE",
              subject,
              email,
              emailVerified: false,
            },
          },
        } as never,
      });
      const issued = await ctx.app
        .get(TokenService)
        .issuePair({ userId: user.id, role: "TALENT" });
      return {
        user,
        subject,
        pair: { ...issued, user: {} as TokenPair["user"] },
      };
    }

    async function expectSessionEnded(pair: TokenPair): Promise<void> {
      expect((await refresh(pair.refreshToken)).status).toBe(401);
      await authed(pair.accessToken).expect(401);
    }

    it("review 1: the owner's first email code drops an unverified identity and ends every session", async () => {
      const squat = await squattedByUnverifiedGoogle();

      await post("/v1/auth/otp/request", { email }).expect(204);
      await post("/v1/auth/otp/verify", {
        email,
        code: ctx.email.lastCodeFor(email),
        signup: { fullName: "Real Owner", consent: CONSENT },
      }).expect(200);

      expect((await userOf()).authIdentities).toHaveLength(0);
      await expectSessionEnded(squat.pair);
      const again = await google({
        subject: squat.subject,
        email,
        emailVerified: false,
      });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe("SOCIAL_EMAIL_UNVERIFIED");
    });

    it("review 1: a verified Apple link drops an unverified identity and ends every session", async () => {
      const squat = await squattedByUnverifiedGoogle();

      await apple({ subject: nextSub("apple"), email }).then((r) =>
        expect(r.status).toBe(200),
      );

      const providers = (await userOf()).authIdentities.map((i) => i.provider);
      expect(providers).toEqual(["APPLE"]);
      await expectSessionEnded(squat.pair);
    });

    it("review 1: a password reset that proves the address drops an unverified identity", async () => {
      const squat = await squattedByUnverifiedGoogle({
        passwordHash: await hashPassword(PASSWORD),
      });
      await forgot().expect(204);

      await reset(resetCodeOf(), "the owner's password").expect(200);

      expect((await userOf()).authIdentities).toHaveLength(0);
      await expectSessionEnded(squat.pair);
    });

    it("review 3: 40 parallel logins check at most 10 passwords", async () => {
      await signup().expect(200);
      const hasher = ctx.app.get(PasswordHasher);
      const verify = jest.spyOn(hasher, "verifyOrDummy");
      try {
        const results = await Promise.all(
          Array.from({ length: 40 }, (_, i) =>
            login(email, `wrong password ${i}`),
          ),
        );
        const statuses = results.map((r) => r.status);
        expect(verify.mock.calls.length).toBeLessThanOrEqual(
          LOGIN_FAILURES_PER_EMAIL_PER_HOUR,
        );
        expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(
          LOGIN_FAILURES_PER_EMAIL_PER_HOUR,
        );
        expect(statuses.filter((s) => s !== 401 && s !== 429)).toEqual([]);
      } finally {
        verify.mockRestore();
      }
      // Spent: even the right password waits for the window.
      expectTooMany(await login());
    });

    it("review 4: a refresh in flight cannot outlive a password reset", async () => {
      const first = (await signup().expect(200)).body as TokenPair;
      await forgot().expect(204);
      const code = resetCodeOf();
      const tokens = ctx.app.get(TokenService);
      const original = tokens.issuePair.bind(tokens);
      let resetDone: Promise<request.Response> | undefined;
      // Pause the rotation after the old refresh token is used up and before
      // the new one is stored, and let the reset run in that gap.
      const spy = jest
        .spyOn(tokens, "issuePair")
        .mockImplementationOnce(async (...args) => {
          resetDone = reset(code, "brand new password 1").then((r) => r);
          await Promise.race([resetDone, sleep(2_000)]);
          return original(...args);
        });
      try {
        const rotated = await refresh(first.refreshToken);
        expect((await resetDone)?.status).toBe(200);
        expect(rotated.status).toBe(200);
        await expectSessionEnded(rotated.body as TokenPair);
      } finally {
        spy.mockRestore();
      }
    });

    it("review 4: a login that checked the old password cannot sign in once a reset commits", async () => {
      await signup().expect(200);
      await forgot().expect(204);
      const code = resetCodeOf();
      const hasher = ctx.app.get(PasswordHasher);
      const original = hasher.verifyOrDummy.bind(hasher);
      const spy = jest
        .spyOn(hasher, "verifyOrDummy")
        .mockImplementationOnce(async (raw, stored) => {
          const matches = await original(raw, stored);
          // The reset commits between the password check and the session.
          await reset(code, "brand new password 1").expect(200);
          return matches;
        });
      try {
        const res = await login();
        expect(res.status).toBe(401);
        expect(res.body.code).toBe("INVALID_CREDENTIALS");
      } finally {
        spy.mockRestore();
      }
    });

    it("review 4: a token minted before the session version moved is refused", async () => {
      const pair = (await signup().expect(200)).body as TokenPair;
      // As if a reset had committed after this pair was stored but its rows
      // were never revoked: only the version says the session is over.
      await prisma.$executeRawUnsafe(
        `UPDATE "User" SET "sessionVersion" = "sessionVersion" + 1 WHERE "id" = $1`,
        pair.user.id,
      );
      await ctx.app.get(PrincipalStatusService).invalidate(pair.user.id);
      await expectSessionEnded(pair);
    });

    it("review 6: forgot takes the same time whether or not a code is sent", async () => {
      await signup().expect(200);
      ctx.email.delayNextAccountCode(4_000);

      let started = Date.now();
      await forgot().expect(204);
      const eligibleMs = Date.now() - started;
      started = Date.now();
      await forgot(`${PREFIX}nobody-${++subSeq}@example.test`).expect(204);
      const unknownMs = Date.now() - started;

      expect(eligibleMs).toBeLessThan(2_500);
      expect(unknownMs).toBeGreaterThanOrEqual(900);
      expect(Math.abs(eligibleMs - unknownMs)).toBeLessThan(600);
      // The slow email still goes out after the answer.
      await waitFor(
        () => ctx.email.accountCodesFor(email, "PASSWORD_RESET").length === 1,
        6_000,
      );
    });

    it("UX phase B1 security review: a refused reset code takes the same time whoever the address is", async () => {
      // Timed end to end, a busy CI runner can only add time to a sample,
      // never take it away. So every sample must meet the floor, and the four
      // kinds of address are compared on their fastest of ROUNDS samples,
      // taken round by round so a slow spell hits all four alike. (A single
      // sample per address failed once on 2026-12-22: 445 ms apart, while
      // the same commit passed elsewhere.) 4 x ROUNDS resets stay inside the
      // per-IP (30/h), per-address (10/h) and per-code (5) budgets, and each
      // answers the same RESET_CODE_INVALID.
      const ROUNDS = 3;
      const timed = async (address: string, code: string) => {
        const started = Date.now();
        const res = await reset(code, "brand new password 1", ip, address);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("RESET_CODE_INVALID");
        return Date.now() - started;
      };
      // An account with a live code, given a wrong one.
      await signup().expect(200);
      await forgot().expect(204);
      const live = resetCodeOf();
      const liveAddress = email;
      const wrong = live === "000000" ? "111111" : "000000";
      // An account with no live code.
      const noCode = fx.email();
      await signup({ email: noCode }).expect(200);
      // An admin (never sent a code) and an address with no account.
      email = fx.email();
      await adminAccount();
      const adminAddress = email;
      const unknown = `${PREFIX}nobody-${++subSeq}@example.test`;

      const tries: Array<[address: string, code: string]> = [
        [liveAddress, wrong],
        [noCode, "123456"],
        [adminAddress, "123456"],
        [unknown, "123456"],
      ];
      const fastest = tries.map(() => Number.POSITIVE_INFINITY);
      for (let round = 0; round < ROUNDS; round++) {
        for (const [i, [address, code]] of tries.entries()) {
          const ms = await timed(address, code);
          expect(ms).toBeGreaterThanOrEqual(450);
          fastest[i] = Math.min(fastest[i], ms);
        }
      }
      expect(Math.max(...fastest) - Math.min(...fastest)).toBeLessThan(300);
    });
  });

  describe("email-code door", () => {
    it("the first code proof clears a password set on the unproven address and ends its sessions", async () => {
      const squatter = (await signup().expect(200)).body as TokenPair;

      await post("/v1/auth/otp/request", { email }).expect(204);
      const verified = await post("/v1/auth/otp/verify", {
        email,
        code: ctx.email.lastCodeFor(email),
        signup: { fullName: "Real Owner", consent: CONSENT },
      });
      expect(verified.status).toBe(200);
      expect(verified.body.user.fullName).toBe("Real Owner");

      const after = await userOf();
      expect(after.passwordHash).toBeNull();
      expect(after.emailVerifiedAt).not.toBeNull();
      expect((await refresh(squatter.refreshToken)).status).toBe(401);
      expect((await login()).body.code).toBe("INVALID_CREDENTIALS");
    });
  });

  // ===========================================================================
  // PATCH /v1/me and fullName on every TokenPair
  // ===========================================================================

  describe("PATCH /v1/me and the name in token answers", () => {
    it("sets the name with the otp/verify signup rule and every later pair carries it", async () => {
      const pair = (await signup().expect(200)).body as TokenPair;
      const patch = (body: unknown) =>
        request(baseUrl)
          .patch("/v1/me")
          .set("Authorization", `Bearer ${pair.accessToken}`)
          .send(body as object);

      const ok = await patch({ fullName: "  Mo\u202ena Zaki  " }).expect(200);
      expect(ok.body).toEqual({ fullName: "Mona Zaki" });
      expect((await userOf()).fullName).toBe("Mona Zaki");

      for (const bad of [
        { fullName: "M" },
        { fullName: "x".repeat(121) },
        {},
      ]) {
        expect((await patch(bad).expect(400)).body.code).toBe(
          "VALIDATION_FAILED",
        );
      }

      const refreshed = await refresh(pair.refreshToken).expect(200);
      expect(refreshed.body.user.fullName).toBe("Mona Zaki");
      expect(refreshed.body.isNewAccount).toBeUndefined();
      expect((await login().expect(200)).body.user.fullName).toBe("Mona Zaki");
    });

    it("refuses an anonymous PATCH /v1/me", async () => {
      await request(baseUrl)
        .patch("/v1/me")
        .send({ fullName: "Mona" })
        .expect(401);
    });

    it("POST /v1/auth/role answers the name and the email too", async () => {
      const user = await fx.newSignup({ fullName: "Role Person" });
      const res = await request(baseUrl)
        .post("/v1/auth/role")
        .set(CLIENT_IP_HEADER, ip)
        .set(PROXY_SECRET_HEADER, PROXY_SECRET)
        .set("Authorization", await fx.bearer(user))
        .send({ role: "PRODUCER" })
        .expect(200);
      expect(res.body.user.fullName).toBe("Role Person");
      expect(res.body.user.email).toBe(user.email);
      expect(res.body.isNewAccount).toBeUndefined();
    });
  });

  // ===========================================================================
  // email on every TokenPair.user
  // ===========================================================================

  describe("the email in token answers", () => {
    it("password login, Google sign-in and refresh answer the stored address", async () => {
      const typed = email.toUpperCase();
      await signup({ email: `  ${typed} ` }).expect(200);

      const logged = (await login(typed).expect(200)).body as TokenPair;
      expect(logged.user.email).toBe(email);
      const refreshed = await refresh(logged.refreshToken).expect(200);
      expect(refreshed.body.user.email).toBe(email);

      const other = fx.email();
      const subject = nextSub("google");
      const viaGoogle = await google(
        { subject, email: other },
        { intent: "signup", role: "PRODUCER", consent: CONSENT },
      );
      expect(viaGoogle.status).toBe(200);
      expect(viaGoogle.body.user.email).toBe(other);
      const again = await google({ subject, email: other });
      expect(again.status).toBe(200);
      expect(again.body.user.email).toBe(other);
    });

    it("a phone-only account answers email null", async () => {
      const phoneOnly = await prisma.user.create({
        data: {
          phone: `+2010${String(process.pid).padStart(8, "0").slice(-8)}`,
          role: "TALENT",
          roleConfirmedAt: new Date(),
          fullName: `${PREFIX}phone only`,
        },
      });
      try {
        const pair = await ctx.app
          .get(TokenService)
          .issuePair({ userId: phoneOnly.id, role: "TALENT" });
        const res = await refresh(pair.refreshToken).expect(200);
        expect(res.body.user).toMatchObject({ id: phoneOnly.id, email: null });
      } finally {
        await prisma.refreshToken.deleteMany({
          where: { userId: phoneOnly.id },
        });
        await prisma.user.delete({ where: { id: phoneOnly.id } });
      }
    });
  });
});

// =============================================================================
// Apple/Google not configured: the app boots, and the doors answer 503.
// =============================================================================

describe("integration — Apple/Google sign-in not configured (round 4)", () => {
  let ctx: TestApp;

  beforeAll(async () => {
    // process.env carries no APPLE_CLIENT_IDS / GOOGLE_CLIENT_IDS.
    const env = { ...process.env };
    delete env.APPLE_CLIENT_IDS;
    delete env.GOOGLE_CLIENT_IDS;
    const config = AppConfigService.fromProcessEnv(env);
    ctx = await createTestApp((b) =>
      b.overrideProvider(AppConfigService).useValue(config),
    );
  });

  afterAll(async () => {
    await ctx.app.get(PrismaService).authRateLimit.deleteMany({
      where: {
        OR: [
          { key: { contains: `nobody-${process.pid}@` } },
          { key: { startsWith: `${RATE_LIMIT_SCOPES.FORGOT_IP}:` } },
        ],
      },
    });
    await ctx.close();
  });

  it.each([
    [
      "/v1/auth/apple",
      { identityToken: "x.y.z", rawNonce: "n", intent: "signin" },
      "APPLE",
    ],
    ["/v1/auth/google", { idToken: "x.y.z", intent: "signin" }, "GOOGLE"],
  ])(
    "%s answers 503 AUTH_PROVIDER_NOT_CONFIGURED",
    async (path, body, provider) => {
      const res = await request(ctx.app.getHttpServer()).post(path).send(body);
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("AUTH_PROVIDER_NOT_CONFIGURED");
      expect(res.body.params).toEqual({ provider });
    },
  );

  it("keeps the password doors working", async () => {
    const res = await request(ctx.app.getHttpServer())
      .post("/v1/auth/password/forgot")
      .send({ email: `nobody-${process.pid}@example.test` });
    expect(res.status).toBe(204);
  });
});

// =============================================================================
// Security review 5: a sign-up must not hold one pooled connection while it
// waits for another. With a pool of 2, parallel Google sign-ups (each
// checking the referral switch) all answer 200.
// =============================================================================

describe("integration — Apple/Google sign-up on a small connection pool (round 4)", () => {
  const POOL_PREFIX = `pwsocpool-${process.pid}-`;
  const POOL_SECRET = "password-social-auth-pool-secret-0123456789";
  let ctx: TestApp;
  let prisma: PrismaService;
  let fx: ReferralFixtures;
  let baseUrl: string;
  let key: SigningKey;

  beforeAll(async () => {
    key = await makeSigningKey(`google-pool-${process.pid}`);
    const url = new URL(process.env.DATABASE_URL as string);
    url.searchParams.set("connection_limit", "2");
    url.searchParams.set("pool_timeout", "3");
    const config = AppConfigService.fromProcessEnv({
      ...process.env,
      DATABASE_URL: url.toString(),
      PROXY_SHARED_SECRET: POOL_SECRET,
      GOOGLE_CLIENT_IDS: TEST_GOOGLE_CLIENT_ID,
    });
    ctx = await createTestApp((b) =>
      b
        .overrideProvider(AppConfigService)
        .useValue(config)
        .overrideProvider(JWKS_FETCHER)
        .useValue(new StubJwksFetcher({ google: [key] })),
    );
    const server = ctx.app.getHttpServer() as Server;
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    prisma = ctx.app.get(PrismaService);
    fx = new ReferralFixtures(prisma, ctx, POOL_PREFIX);
    await fx.sweep();
  });

  afterAll(async () => {
    await fx.sweep();
    await prisma.authRateLimit.deleteMany({
      where: { key: { contains: ":203.0.113." } },
    });
    await ctx.close();
  });

  it("review 5: 8 parallel talent sign-ups with a pool of 2 all succeed", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, async (_, i) => {
        const address = fx.email();
        const idToken = await googleToken(key, {
          subject: `pool-${process.pid}-${i}`,
          email: address,
          emailVerified: true,
          hd: address.split("@")[1],
        });
        return request(baseUrl)
          .post("/v1/auth/google")
          .set(CLIENT_IP_HEADER, `203.0.113.${i + 1}`)
          .set(PROXY_SECRET_HEADER, POOL_SECRET)
          .send({
            idToken,
            intent: "signup",
            role: "TALENT",
            consent: CONSENT,
          });
      }),
    );
    expect(results.map((r) => [r.status, r.body.code])).toEqual(
      results.map(() => [200, undefined]),
    );
  });
});
