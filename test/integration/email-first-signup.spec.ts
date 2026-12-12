import request from "supertest";
import { LEGAL_DOC_VERSIONS, type TokenPair } from "@shared";

import {
  CLIENT_IP_HEADER,
  PROXY_SECRET_HEADER,
} from "../../src/common/middleware/client-ip.middleware";
import { AppConfigService } from "../../src/config/config.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { MAX_CODE_ATTEMPTS } from "../../src/modules/auth/otp/otp.constants";
import { OtpService } from "../../src/modules/auth/otp/otp.service";
import { EMAIL_PORT } from "../../src/modules/auth/ports/email.port";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Round 4 set 2, Part 1 — email-first sign-up, end to end over HTTP.
// -----------------------------------------------------------------------------
//   §1.1 POST /v1/auth/email/status: { exists } for a finished account or an
//        admin; rate limited per email and per IP with the same 429 as a
//        throttled otp/request; sends nothing, creates nothing.
//   §1.2 the otp/request + otp/verify + auth/role answers the app relies on.
//   §1.3 a code verify answered SIGNUP_REQUIRED with stays usable 15 minutes
//        from then (never past 30 from issue); nothing else is extended.
//   Code email copy: sign-in for an address with an account, "create your
//        account" otherwise.
// Every request carries a per-test client IP through the trusted proxy
// headers, so the low per-IP limit set here only bites where a test means it.
// =============================================================================

const PROXY_SECRET = "email-first-signup-proxy-secret-0123456789";
const STATUS_PER_EMAIL = 3;
const STATUS_PER_IP = 5;
const OTP_PER_EMAIL = 4;
const MINUTE = 60_000;
const PREFIX = `ef-${process.pid}-`;
// TEST-NET-3: every IPv4 this suite uses, so its buckets can be swept.
const IP_PREFIX = "203.0.113.";
// The IPv6 documentation range, one /48 per run: its /64 buckets are swept.
const IPV6_PREFIX = `2001:db8:${(process.pid % 0xffff).toString(16)}:`;

/** The app's OtpService on a clock the test sets (its `now()` seam). */
class ClockedOtpService extends OtpService {
  at: number | null = null;

  protected override now(): Date {
    return this.at === null ? new Date() : new Date(this.at);
  }
}

const SIGNUP = {
  fullName: "Email First",
  consent: {
    termsVersion: LEGAL_DOC_VERSIONS.TERMS,
    privacyVersion: LEGAL_DOC_VERSIONS.PRIVACY,
    locale: "en" as const,
  },
};

describe("integration — email-first sign-up (round 4 set 2, part 1)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let clock: ClockedOtpService;
  let seq = 0;
  let ipSeq = 0;
  let ipv6Seq = 0;
  let email: string;
  let ip: string;

  const server = () => ctx.app.getHttpServer();

  async function sweep(): Promise<void> {
    const users = { email: { startsWith: PREFIX } };
    await prisma.refreshToken.deleteMany({ where: { user: users } });
    await prisma.userConsent.deleteMany({ where: { user: users } });
    await prisma.user.deleteMany({ where: users });
    await prisma.emailOtp.deleteMany({ where: users });
    await prisma.authRateLimit.deleteMany({
      where: {
        OR: [
          { key: { contains: PREFIX } },
          { key: { contains: `:${IP_PREFIX}` } },
          { key: { contains: `:${IPV6_PREFIX}` } },
        ],
      },
    });
  }

  beforeAll(async () => {
    const config = AppConfigService.fromProcessEnv({
      ...process.env,
      PROXY_SHARED_SECRET: PROXY_SECRET,
      EMAIL_STATUS_MAX_PER_HOUR: String(STATUS_PER_EMAIL),
      EMAIL_STATUS_MAX_PER_IP_PER_HOUR: String(STATUS_PER_IP),
      OTP_MAX_PER_HOUR: String(OTP_PER_EMAIL),
      OTP_TTL_SECONDS: "300",
      OTP_SIGNUP_HOLD_SECONDS: "900",
      OTP_SIGNUP_HOLD_MAX_SECONDS: "1800",
    });
    ctx = await createTestApp((b) =>
      b
        .overrideProvider(AppConfigService)
        .useValue(config)
        .overrideProvider(OtpService)
        .useFactory({
          factory: (
            db: PrismaService,
            cfg: AppConfigService,
            mail: ConstructorParameters<typeof OtpService>[2],
          ) => new ClockedOtpService(db, cfg, mail),
          inject: [PrismaService, AppConfigService, EMAIL_PORT],
        }),
    );
    prisma = ctx.app.get(PrismaService);
    clock = ctx.app.get(OtpService) as ClockedOtpService;
    await sweep();
  });

  afterAll(async () => {
    await sweep();
    await ctx.close();
  });

  beforeEach(() => {
    seq += 1;
    email = `${PREFIX}${seq}@example.test`;
    ip = `${IP_PREFIX}${++ipSeq}`;
    ctx.email.clear();
    clock.at = null;
  });

  function post(path: string, body: unknown, from = ip): request.Test {
    return request(server())
      .post(path)
      .set(CLIENT_IP_HEADER, from)
      .set(PROXY_SECRET_HEADER, PROXY_SECRET)
      .send(body as object);
  }

  const status = (address = email, from = ip) =>
    post("/v1/auth/email/status", { email: address }, from);

  async function requestCode(address = email, from = ip): Promise<string> {
    await post("/v1/auth/otp/request", { email: address }, from).expect(204);
    return ctx.email.lastCodeFor(address);
  }

  const verify = (body: Record<string, unknown>) =>
    post("/v1/auth/otp/verify", body);

  function freshIp(): string {
    return `${IP_PREFIX}${++ipSeq}`;
  }

  /** The first four groups of a fresh IPv6 /64, e.g. `2001:db8:1a2b:3`. */
  function freshIpv6Net(): string {
    return `${IPV6_PREFIX}${(++ipv6Seq).toString(16)}`;
  }

  // --- account shapes --------------------------------------------------------

  const talentProfile = {
    displayName: "Email First",
    dob: new Date("1995-05-05T00:00:00.000Z"),
    gender: "FEMALE" as const,
    city: "Cairo",
    governorate: "Cairo",
    categories: ["ACTOR" as const],
    languages: [],
    dialects: [],
    skills: [],
  };
  const producerProfile = {
    companyName: "Email First Studio",
    companyType: "studio",
    city: "Cairo",
    governorate: "Cairo",
  };

  function finishedTalent(address = email) {
    return prisma.user.create({
      data: {
        email: address,
        emailVerifiedAt: new Date(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        accountType: "ADULT_TALENT",
        locale: "en",
        fullName: "Finished Talent",
        talentProfile: { create: talentProfile },
      },
    });
  }

  function finishedProducer(address = email) {
    return prisma.user.create({
      data: {
        email: address,
        emailVerifiedAt: new Date(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        accountType: "AGENT_CLIENT",
        locale: "en",
        fullName: "Finished Producer",
        producerProfile: { create: producerProfile },
      },
    });
  }

  function admin(address = email) {
    return prisma.user.create({
      data: {
        email: address,
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
        fullName: "Admin Person",
      },
    });
  }

  /** A sign-up that stopped before the profile. */
  function halfMade(
    address = email,
    role: "TALENT" | "PRODUCER" = "TALENT",
    locale: "en" | "ar" = "en",
  ) {
    return prisma.user.create({
      data: {
        email: address,
        emailVerifiedAt: new Date(),
        role,
        roleConfirmedAt: role === "PRODUCER" ? new Date() : null,
        locale,
        fullName: "Half Made",
      },
    });
  }

  /** "Delete my account": the row and its profile locked at one instant. */
  function deletedTalent(address = email) {
    const deletedAt = new Date("2026-11-20T10:00:00.000Z");
    return prisma.user.create({
      data: {
        email: address,
        emailVerifiedAt: new Date(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
        deletedAt,
        talentProfile: { create: { ...talentProfile, deletedAt } },
      },
    });
  }

  // ===========================================================================
  // §1.1 POST /v1/auth/email/status
  // ===========================================================================
  describe("POST /v1/auth/email/status", () => {
    it.each([
      ["a finished talent account", finishedTalent],
      ["a finished producer account", finishedProducer],
      ["an admin account", admin],
    ])(
      "answers 200 { exists: true } for %s, and nothing else",
      async (_l, make) => {
        await make(email);

        const res = await status().expect(200);

        expect(res.body).toEqual({ exists: true });
      },
    );

    it.each([
      ["an unknown address", async () => undefined],
      ["a half-made row (no role, no profile)", () => halfMade(email)],
      [
        "a half-made row (confirmed producer, no profile)",
        () => halfMade(email, "PRODUCER"),
      ],
      ["a deleted (locked) account", () => deletedTalent(email)],
    ])("answers 200 { exists: false } for %s", async (_l, make) => {
      await make();

      const res = await status().expect(200);

      expect(res.body).toEqual({ exists: false });
    });

    it("reads the address the way the code request does: trimmed, any case", async () => {
      await finishedTalent(email);

      const res = await status(`  ${email.toUpperCase()} `).expect(200);

      expect(res.body).toEqual({ exists: true });
    });

    it("sends no email and creates or changes nothing but its own counters", async () => {
      const existing = await finishedTalent(email);
      const unknown = `${PREFIX}${seq}-unknown@example.test`;

      await status(email).expect(200);
      await status(unknown).expect(200);

      expect(ctx.email.countFor(email)).toBe(0);
      expect(ctx.email.countFor(unknown)).toBe(0);
      expect(await prisma.user.count({ where: { email: unknown } })).toBe(0);
      expect(
        await prisma.user.findUniqueOrThrow({ where: { id: existing.id } }),
      ).toEqual(existing);
      expect(
        await prisma.emailOtp.count({
          where: { email: { in: [email, unknown] } },
        }),
      ).toBe(0);
      expect(
        await prisma.refreshToken.count({ where: { userId: existing.id } }),
      ).toBe(0);
      // Only the email-status buckets moved — never the code-request ones.
      const buckets = await prisma.authRateLimit.findMany({
        where: {
          OR: [
            { key: { endsWith: email } },
            { key: { endsWith: unknown } },
            { key: { endsWith: `:${ip}` } },
          ],
        },
      });
      const counts = Object.fromEntries(buckets.map((b) => [b.key, b.count]));
      expect(counts).toEqual({
        [`email-status:email:${email}`]: 1,
        [`email-status:email:${unknown}`]: 1,
        [`email-status:ip:${ip}`]: 2,
      });
    });

    it.each([
      ["a malformed address", { email: "not-an-email" }],
      ["a missing address", {}],
      ["an address over 254 characters", { email: `${"a".repeat(250)}@x.io` }],
    ])(
      "refuses %s with the same validation error as otp/request",
      async (_l, body) => {
        const res = await post("/v1/auth/email/status", body).expect(400);
        const otp = await post("/v1/auth/otp/request", body).expect(400);

        expect(res.body).toMatchObject({
          status: 400,
          code: "VALIDATION_FAILED",
          type: "urn:onset:error:VALIDATION_FAILED",
        });
        expect(res.body.params.issues[0].path).toEqual(["email"]);
        const shape = (b: Record<string, unknown>) => ({
          type: b.type,
          code: b.code,
          status: b.status,
          title: b.title,
          detail: b.detail,
          params: b.params,
        });
        expect(shape(res.body)).toEqual(shape(otp.body));
        // Refused before any counter moved.
        expect(
          await prisma.authRateLimit.count({
            where: { key: `email-status:ip:${ip}` },
          }),
        ).toBe(0);
      },
    );

    /** status + code + params keys + the URN: what the app reads off a 429. */
    function tooManyShape(res: request.Response) {
      return {
        httpStatus: res.status,
        status: res.body.status,
        code: res.body.code,
        type: res.body.type,
        paramKeys: Object.keys(res.body.params ?? {}),
      };
    }

    async function throttledOtpRequest(): Promise<request.Response> {
      const address = `${PREFIX}${seq}-otp@example.test`;
      for (let i = 0; i < OTP_PER_EMAIL; i++) {
        await post(
          "/v1/auth/otp/request",
          { email: address },
          freshIp(),
        ).expect(204);
      }
      return post("/v1/auth/otp/request", { email: address }, freshIp()).expect(
        429,
      );
    }

    it(`answers the ${STATUS_PER_EMAIL + 1}th check of one address within the hour with the same 429 as a throttled otp/request`, async () => {
      for (let i = 0; i < STATUS_PER_EMAIL; i++) {
        await status(email, freshIp()).expect(200);
      }

      const limited = await status(email, freshIp()).expect(429);
      const otpLimited = await throttledOtpRequest();

      expect(limited.body).toMatchObject({
        status: 429,
        code: "OTP_TOO_MANY_ATTEMPTS",
        type: "urn:onset:error:OTP_TOO_MANY_ATTEMPTS",
      });
      expect(limited.body.params).toEqual({
        retryAfterSeconds: expect.any(Number),
      });
      expect(limited.body.params.retryAfterSeconds).toBeGreaterThan(3500);
      expect(limited.body.params.retryAfterSeconds).toBeLessThanOrEqual(3600);
      expect(tooManyShape(limited)).toEqual(tooManyShape(otpLimited));
      // Another address is its own bucket.
      await status(`${PREFIX}${seq}-other@example.test`, freshIp()).expect(200);
    });

    it(`answers the ${STATUS_PER_IP + 1}th check from one IP within the hour with the same 429, whatever the address`, async () => {
      for (let i = 0; i < STATUS_PER_IP; i++) {
        await status(`${PREFIX}${seq}-${i}@example.test`).expect(200);
      }

      const limited = await status(`${PREFIX}${seq}-last@example.test`).expect(
        429,
      );
      const otpLimited = await throttledOtpRequest();

      expect(limited.body.code).toBe("OTP_TOO_MANY_ATTEMPTS");
      expect(limited.body.params.retryAfterSeconds).toBeGreaterThan(3500);
      expect(tooManyShape(limited)).toEqual(tooManyShape(otpLimited));
      // Another IP is its own bucket.
      await status(`${PREFIX}${seq}-last@example.test`, freshIp()).expect(200);
    });

    it(`counts one IPv6 /64 as one IP: the ${STATUS_PER_IP + 1}th check from anywhere in it is refused`, async () => {
      const net = freshIpv6Net();
      const inNet = [
        `${net}::1`,
        `${net}:ffff:ffff:ffff:ffff`,
        `${net.toUpperCase()}:0:0:0:abcd`,
        `${net}:1234:5678::9`,
        `${net}::203.0.113.250`,
      ];
      for (const [i, from] of inNet.entries()) {
        await status(`${PREFIX}${seq}-${i}@example.test`, from).expect(200);
      }

      const limited = await status(
        `${PREFIX}${seq}-last@example.test`,
        `${net}::2`,
      );
      expect(limited.status).toBe(429);
      expect(limited.body.code).toBe("OTP_TOO_MANY_ATTEMPTS");
      // The neighbouring /64 is its own bucket.
      await status(
        `${PREFIX}${seq}-last@example.test`,
        `${freshIpv6Net()}::1`,
      ).expect(200);

      const bucket = await prisma.authRateLimit.findUniqueOrThrow({
        where: { key: `email-status:ip:${net}::/64` },
      });
      expect(bucket.count).toBe(STATUS_PER_IP + 1);
    });

    it("keys the code request's IP bucket the same way: the IPv6 /64, the IPv4 of a mapped address", async () => {
      const net = freshIpv6Net();
      const v4 = freshIp();
      await post("/v1/auth/otp/request", { email }, `${net}::1`).expect(204);
      await post("/v1/auth/otp/request", { email }, `${net}::2`).expect(204);
      await post("/v1/auth/otp/request", { email }, v4).expect(204);
      await post("/v1/auth/otp/request", { email }, `::ffff:${v4}`).expect(204);

      const buckets = await prisma.authRateLimit.findMany({
        where: { key: { in: [`otp:ip:${net}::/64`, `otp:ip:${v4}`] } },
      });
      expect(Object.fromEntries(buckets.map((b) => [b.key, b.count]))).toEqual({
        [`otp:ip:${net}::/64`]: 2,
        [`otp:ip:${v4}`]: 2,
      });
    });

    it("never spends the code-request budget, and is not blocked by it", async () => {
      // Status checks up to their limit: codes still go out.
      for (let i = 0; i < STATUS_PER_EMAIL; i++) {
        await status(email, freshIp()).expect(200);
      }
      await status(email, freshIp()).expect(429);
      for (let i = 0; i < OTP_PER_EMAIL; i++) {
        await post("/v1/auth/otp/request", { email }, freshIp()).expect(204);
      }

      // Code requests up to their limit: the status check still answers.
      const other = `${PREFIX}${seq}-other@example.test`;
      for (let i = 0; i < OTP_PER_EMAIL; i++) {
        await post("/v1/auth/otp/request", { email: other }, freshIp()).expect(
          204,
        );
      }
      await post("/v1/auth/otp/request", { email: other }, freshIp()).expect(
        429,
      );
      await status(other, freshIp()).expect(200);
    });
  });

  // ===========================================================================
  // §1.2 — the answers the app's email-first flow relies on.
  // ===========================================================================
  describe("otp/request, otp/verify and auth/role (§1.2)", () => {
    it("sends a code whether or not the address has an account", async () => {
      const unknown = `${PREFIX}${seq}-new@example.test`;
      await finishedTalent(email);

      await post("/v1/auth/otp/request", { email: unknown }).expect(204);
      await post("/v1/auth/otp/request", { email }).expect(204);

      expect(ctx.email.countFor(unknown)).toBe(1);
      expect(ctx.email.countFor(email)).toBe(1);
    });

    it.each([
      ["talent", finishedTalent, "TALENT"],
      ["producer", finishedProducer, "PRODUCER"],
    ] as const)(
      "signs a finished %s account in without a signup block (exists: true)",
      async (_l, make, role) => {
        const user = await make(email);
        expect((await status().expect(200)).body).toEqual({ exists: true });
        const code = await requestCode();

        const res = await verify({ email, code }).expect(200);

        const pair = res.body as TokenPair;
        expect(pair.user.id).toBe(user.id);
        expect(pair.user.role).toBe(role);
        expect(pair.isNewAccount).toBe(false);
      },
    );

    it("answers SIGNUP_REQUIRED to an unknown address and the same code then creates the account", async () => {
      expect((await status().expect(200)).body).toEqual({ exists: false });
      const code = await requestCode();

      const refused = await verify({ email, code }).expect(409);
      expect(refused.body.code).toBe("SIGNUP_REQUIRED");
      expect(await prisma.user.count({ where: { email } })).toBe(0);
      const otp = await prisma.emailOtp.findUniqueOrThrow({ where: { email } });
      expect(otp.attempts).toBe(0);

      const created = await verify({ email, code, signup: SIGNUP }).expect(200);
      expect((created.body as TokenPair).isNewAccount).toBe(true);
    });

    it.each([
      ["never picked a role", "TALENT"],
      ["confirmed a role but made no profile", "PRODUCER"],
    ] as const)(
      "answers SIGNUP_REQUIRED to a half-made row that %s, then completes its sign-up with the same code",
      async (_l, role) => {
        const row = await halfMade(email, role, "ar");
        expect((await status().expect(200)).body).toEqual({ exists: false });
        const code = await requestCode();

        const refused = await verify({ email, code }).expect(409);
        expect(refused.body.code).toBe("SIGNUP_REQUIRED");

        const res = await verify({ email, code, signup: SIGNUP }).expect(200);
        const pair = res.body as TokenPair;
        expect(pair.user.id).toBe(row.id);
        expect(pair.isNewAccount).toBe(false);
        expect(pair.user.locale).toBe("en");
        const user = await prisma.user.findUniqueOrThrow({
          where: { id: row.id },
          include: { consents: true },
        });
        // Consent appended; what the sign-up screens took this time wins
        // over what the abandoned attempt left.
        expect(user.consents.map((c) => c.doc).sort()).toEqual([
          "PRIVACY",
          "TERMS",
        ]);
        expect(user.fullName).toBe(SIGNUP.fullName);
        expect(user.locale).toBe("en");
      },
    );

    it("lets a half-made PRODUCER row sign up again as a talent: new name and locale, then auth/role TALENT", async () => {
      const row = await halfMade(email, "PRODUCER", "ar");
      const code = await requestCode();

      const refused = await verify({ email, code }).expect(409);
      expect(refused.body.code).toBe("SIGNUP_REQUIRED");

      const signup = {
        fullName: "Brand New Name",
        consent: { ...SIGNUP.consent, locale: "en" as const },
      };
      const signedUp = (await verify({ email, code, signup }).expect(200))
        .body as TokenPair;
      expect(signedUp.isNewAccount).toBe(false);
      expect(signedUp.user).toMatchObject({
        id: row.id,
        role: "PRODUCER",
        locale: "en",
      });
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: row.id },
        include: { consents: true },
      });
      expect(user.fullName).toBe("Brand New Name");
      expect(user.locale).toBe("en");
      expect(user.consents).toHaveLength(2);

      const switched = (
        await request(server())
          .post("/v1/auth/role")
          .set("Authorization", `Bearer ${signedUp.accessToken}`)
          .send({ role: "TALENT", accountType: "ADULT_TALENT" })
          .expect(200)
      ).body as TokenPair;
      expect(switched.user).toMatchObject({
        id: row.id,
        role: "TALENT",
        roleConfirmed: true,
        locale: "en",
      });
      const claims = JSON.parse(
        Buffer.from(
          switched.accessToken.split(".")[1]!,
          "base64url",
        ).toString(),
      ) as { sub: string; role: string };
      expect(claims).toMatchObject({ sub: row.id, role: "TALENT" });
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id: row.id } })).role,
      ).toBe("TALENT");
    });

    it("answers 409 ACCOUNT_EXISTS to a signup on a finished account (kept for the race), then signs in with the same code", async () => {
      const user = await finishedProducer(email);
      const code = await requestCode();

      const refused = await verify({ email, code, signup: SIGNUP }).expect(409);
      expect(refused.body.code).toBe("ACCOUNT_EXISTS");
      expect(refused.body.params).toEqual({ role: "PRODUCER" });

      const res = await verify({ email, code }).expect(200);
      expect((res.body as TokenPair).user.id).toBe(user.id);
    });

    it("sends an admin to the back office (exists: true, ADMIN_AUTH_REQUIRED)", async () => {
      await admin(email);
      expect((await status().expect(200)).body).toEqual({ exists: true });
      const code = await requestCode();

      const res = await verify({ email, code }).expect(403);

      expect(res.body.code).toBe("ADMIN_AUTH_REQUIRED");
    });

    it("tells a deleted account it is locked only after a correct code (exists: false, ACCOUNT_LOCKED, code spent)", async () => {
      await deletedTalent(email);
      expect((await status().expect(200)).body).toEqual({ exists: false });
      const code = await requestCode();

      const locked = await verify({ email, code }).expect(403);
      expect(locked.body.code).toBe("ACCOUNT_LOCKED");
      const withSignup = await verify({ email, code, signup: SIGNUP }).expect(
        400,
      );
      expect(withSignup.body.code).toBe("OTP_EXPIRED");

      // With the signup block from the start: the same lock, never a new account.
      const again = await requestCode();
      const lockedAgain = await verify({
        email,
        code: again,
        signup: SIGNUP,
      }).expect(403);
      expect(lockedAgain.body.code).toBe("ACCOUNT_LOCKED");
      expect(await prisma.user.count({ where: { email } })).toBe(1);
    });

    it("runs the whole new-user path: status → code → SIGNUP_REQUIRED → signup → role → profile → exists", async () => {
      expect((await status().expect(200)).body).toEqual({ exists: false });
      const code = await requestCode();
      await verify({ email, code }).expect(409);
      const created = (
        await verify({ email, code, signup: SIGNUP }).expect(200)
      ).body as TokenPair;
      expect(created.user.roleConfirmed).toBe(false);

      const role = await request(server())
        .post("/v1/auth/role")
        .set("Authorization", `Bearer ${created.accessToken}`)
        .send({ role: "PRODUCER", accountType: "AGENT_CLIENT" })
        .expect(200);
      const producer = role.body as TokenPair;
      expect(producer.user).toMatchObject({
        id: created.user.id,
        role: "PRODUCER",
        roleConfirmed: true,
      });
      // Not finished until the profile exists.
      expect((await status().expect(200)).body).toEqual({ exists: false });

      await request(server())
        .post("/v1/producers/me")
        .set("Authorization", `Bearer ${producer.accessToken}`)
        .send(producerProfile)
        .expect(201);
      expect((await status().expect(200)).body).toEqual({ exists: true });

      // Next time: straight in with its own role.
      const next = await requestCode();
      const signedIn = (await verify({ email, code: next }).expect(200))
        .body as TokenPair;
      expect(signedIn.user).toMatchObject({
        id: created.user.id,
        role: "PRODUCER",
      });
    });
  });

  // ===========================================================================
  // §1.3 — how long a code stays usable after SIGNUP_REQUIRED.
  // ===========================================================================
  describe("code lifetime after SIGNUP_REQUIRED (§1.3)", () => {
    const at = (t0: number, ms: number) => {
      clock.at = t0 + ms;
    };

    async function otpRow() {
      return prisma.emailOtp.findUniqueOrThrow({ where: { email } });
    }

    it("keeps the code for 15 minutes from the SIGNUP_REQUIRED answer, so a signup at +10 minutes creates the account", async () => {
      const t0 = Date.now();
      at(t0, 0);
      const code = await requestCode();
      const issued = (await otpRow()).createdAt.getTime();
      expect((await otpRow()).expiresAt.getTime()).toBe(issued + 5 * MINUTE);

      at(t0, 1 * MINUTE);
      await verify({ email, code }).expect(409);
      expect((await otpRow()).expiresAt.getTime()).toBe(issued + 16 * MINUTE);

      at(t0, 10 * MINUTE);
      const res = await verify({ email, code, signup: SIGNUP }).expect(200);
      expect((res.body as TokenPair).isNewAccount).toBe(true);
    });

    it("does the same for a half-made row", async () => {
      const row = await halfMade(email);
      const t0 = Date.now();
      at(t0, 0);
      const code = await requestCode();

      at(t0, 1 * MINUTE);
      await verify({ email, code }).expect(409);

      at(t0, 10 * MINUTE);
      const res = await verify({ email, code, signup: SIGNUP }).expect(200);
      expect((res.body as TokenPair).user.id).toBe(row.id);
    });

    it("answers OTP_EXPIRED once the 15 minutes are over", async () => {
      const t0 = Date.now();
      at(t0, 0);
      const code = await requestCode();
      at(t0, 1 * MINUTE);
      await verify({ email, code }).expect(409);

      at(t0, 16 * MINUTE + 1_000);
      const res = await verify({ email, code, signup: SIGNUP }).expect(400);

      expect(res.body.code).toBe("OTP_EXPIRED");
      expect(await prisma.user.count({ where: { email } })).toBe(0);
    });

    it("never keeps a code past 30 minutes from issue, however often SIGNUP_REQUIRED is answered", async () => {
      const t0 = Date.now();
      at(t0, 0);
      const code = await requestCode();
      const issued = (await otpRow()).createdAt.getTime();

      for (const minute of [1, 14, 20, 29]) {
        at(t0, minute * MINUTE);
        await verify({ email, code }).expect(409);
      }
      expect((await otpRow()).expiresAt.getTime()).toBe(issued + 30 * MINUTE);

      at(t0, 30 * MINUTE + 1_000);
      const res = await verify({ email, code, signup: SIGNUP }).expect(400);
      expect(res.body.code).toBe("OTP_EXPIRED");
    });

    it("still counts and locks wrong codes during the window", async () => {
      const t0 = Date.now();
      at(t0, 0);
      const code = await requestCode();
      const wrong = code === "000000" ? "111111" : "000000";
      at(t0, 1 * MINUTE);
      await verify({ email, code }).expect(409);

      at(t0, 10 * MINUTE);
      for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) {
        const res = await verify({ email, code: wrong }).expect(400);
        expect(res.body.code).toBe("OTP_INVALID");
      }
      const locked = await verify({ email, code, signup: SIGNUP }).expect(429);

      expect(locked.body.code).toBe("OTP_TOO_MANY_ATTEMPTS");
      expect(await prisma.user.count({ where: { email } })).toBe(0);
    });

    it("still expires a code at 5 minutes when verify never answered SIGNUP_REQUIRED", async () => {
      const t0 = Date.now();
      at(t0, 0);
      const code = await requestCode();

      at(t0, 5 * MINUTE + 1_000);
      const res = await verify({ email, code, signup: SIGNUP }).expect(400);

      expect(res.body.code).toBe("OTP_EXPIRED");
    });

    it("does not extend a code on ACCOUNT_EXISTS or after a wrong guess", async () => {
      await finishedTalent(email);
      const t0 = Date.now();
      at(t0, 0);
      const code = await requestCode();
      const wrong = code === "000000" ? "111111" : "000000";
      const issued = (await otpRow()).createdAt.getTime();

      at(t0, 1 * MINUTE);
      await verify({ email, code, signup: SIGNUP }).expect(409);
      await verify({ email, code: wrong }).expect(400);
      expect((await otpRow()).expiresAt.getTime()).toBe(issued + 5 * MINUTE);

      at(t0, 5 * MINUTE + 1_000);
      const res = await verify({ email, code }).expect(400);
      expect(res.body.code).toBe("OTP_EXPIRED");
    });
  });

  // ===========================================================================
  // The code email: sign-in copy for an address with an account, "create
  // your account" copy otherwise. otp/request answers 204 either way.
  // ===========================================================================
  describe("code email copy", () => {
    it.each([
      ["a finished talent", "SIGN_IN", finishedTalent],
      ["a finished producer", "SIGN_IN", finishedProducer],
      ["an admin", "SIGN_IN", admin],
      ["an unknown address", "SIGN_UP", async () => undefined],
      ["a half-made row", "SIGN_UP", (a: string) => halfMade(a)],
      ["a deleted account", "SIGN_UP", deletedTalent],
    ] as const)("sends %s the %s copy", async (_l, purpose, make) => {
      await make(email);

      await post("/v1/auth/otp/request", { email }).expect(204);

      const sent = ctx.email.lastFor(email);
      expect(sent.purpose).toBe(purpose);
      // The stated expiry stays the normal TTL.
      expect(sent.expiresInMinutes).toBe(5);
    });
  });
});
