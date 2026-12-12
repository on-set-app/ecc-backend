import request from "supertest";
import { LEGAL_DOC_VERSIONS, type TokenPair } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { MAX_CODE_ATTEMPTS } from "../../src/modules/auth/otp/otp.constants";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Auth flow: email code → pair → refresh → reuse detection (2026-11-02).
// An unknown address must pass consent before an account exists; a known
// one signs in. Addresses are case-insensitive end to end.
// =============================================================================

describe("integration — auth flow (email code → pair → refresh → reuse detection)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;

  const EMAIL = "auth-flow@example.test";
  const SIGNUP = {
    fullName: "Auth Flow",
    consent: {
      termsVersion: LEGAL_DOC_VERSIONS.TERMS,
      privacyVersion: LEGAL_DOC_VERSIONS.PRIVACY,
      locale: "en" as const,
    },
  };
  const server = () => ctx.app.getHttpServer();

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: EMAIL } });
    await ctx.close();
  });

  beforeEach(async () => {
    ctx.email.clear();
    await prisma.emailOtp.deleteMany({ where: { email: EMAIL } });
    await prisma.authRateLimit.deleteMany({
      where: { key: { endsWith: EMAIL } },
    });
    await prisma.refreshToken.deleteMany({ where: { user: { email: EMAIL } } });
    await prisma.userConsent.deleteMany({ where: { user: { email: EMAIL } } });
    await prisma.user.deleteMany({ where: { email: EMAIL } });
  });

  async function requestCode(email = EMAIL, locale?: "en" | "ar") {
    await request(server())
      .post("/v1/auth/otp/request")
      .send({ email, locale })
      .expect(204);
    return ctx.email.lastCodeFor(email);
  }

  async function signUp(): Promise<TokenPair> {
    const code = await requestCode();
    const res = await request(server())
      .post("/v1/auth/otp/verify")
      .send({ email: EMAIL, code, signup: SIGNUP })
      .expect(200);
    return res.body as TokenPair;
  }

  async function logIn(email = EMAIL): Promise<TokenPair> {
    const code = await requestCode(email);
    const res = await request(server())
      .post("/v1/auth/otp/verify")
      .send({ email, code })
      .expect(200);
    return res.body as TokenPair;
  }

  it("refuses to create an account without consent, then creates it on the retry with the same code", async () => {
    const code = await requestCode(EMAIL, "en");
    expect(ctx.email.lastFor(EMAIL).locale).toBe("en");

    const refused = await request(server())
      .post("/v1/auth/otp/verify")
      .send({ email: EMAIL, code })
      .expect(409);
    expect(refused.body.code).toBe("SIGNUP_REQUIRED");
    expect(await prisma.user.count({ where: { email: EMAIL } })).toBe(0);

    const res = await request(server())
      .post("/v1/auth/otp/verify")
      .send({ email: EMAIL, code, signup: SIGNUP })
      .expect(200);
    const pair = res.body as TokenPair;
    expect(pair.isNewAccount).toBe(true);
    expect(pair.user.role).toBe("TALENT");
    expect(pair.user.locale).toBe("en");

    const user = await prisma.user.findUniqueOrThrow({
      where: { email: EMAIL },
      include: { consents: true },
    });
    expect(user.fullName).toBe("Auth Flow");
    expect(user.emailVerifiedAt).not.toBeNull();
    expect(user.phone).toBeNull();
    expect(user.phoneVerifiedAt).toBeNull();
    expect(user.consents.map((c) => c.doc).sort()).toEqual([
      "PRIVACY",
      "TERMS",
    ]);

    // The code was single-use.
    await request(server())
      .post("/v1/auth/otp/verify")
      .send({ email: EMAIL, code, signup: SIGNUP })
      .expect(400);
  });

  it("signs an existing account in, whatever the case of the typed address", async () => {
    const created = await signUp();
    // Finished (a live profile for its role): since round 4 set 2 a row
    // without one answers SIGNUP_REQUIRED instead (email-first-signup.spec).
    await prisma.talentProfile.create({
      data: {
        userId: created.user.id,
        displayName: "Auth Flow",
        dob: new Date("1995-05-05T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        dialects: [],
        skills: [],
      },
    });

    const pair = await logIn("  Auth-Flow@Example.TEST ");

    expect(pair.user.id).toBe(created.user.id);
    expect(pair.isNewAccount).toBe(false);
    const active = await prisma.refreshToken.count({
      where: { userId: pair.user.id, revokedAt: null },
    });
    expect(active).toBe(2);
  });

  it("keeps email uniqueness case-insensitive even for a write that skips the DTO", async () => {
    await signUp();

    await expect(
      prisma.user.create({
        data: { email: "AUTH-FLOW@example.test", role: "TALENT" },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("lets a phone-only account (pre-email) coexist", async () => {
    const legacy = await prisma.user.create({
      data: { phone: "+201077700555", role: "TALENT", locale: "ar" },
    });
    try {
      const pair = await signUp();
      expect(pair.user.id).not.toBe(legacy.id);
    } finally {
      await prisma.user.delete({ where: { id: legacy.id } });
    }
  });

  it("rejects an incorrect code", async () => {
    await signUp();
    const code = await requestCode();
    const wrong = code === "000000" ? "111111" : "000000";
    const res = await request(server())
      .post("/v1/auth/otp/verify")
      .send({ email: EMAIL, code: wrong })
      .expect(400);
    expect(res.body.code).toBe("OTP_INVALID");
  });

  it("rejects the retired phone body", async () => {
    await request(server())
      .post("/v1/auth/otp/request")
      .send({ phone: "01012345678" })
      .expect(400);
  });

  it("rotates the refresh token and revokes the previous one", async () => {
    const first = await signUp();

    const res = await request(server())
      .post("/v1/auth/refresh")
      .send({ refreshToken: first.refreshToken })
      .expect(200);

    const second = res.body as TokenPair;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.accessToken).not.toBe(first.accessToken);

    const activeCount = await prisma.refreshToken.count({
      where: { userId: first.user.id, revokedAt: null },
    });
    expect(activeCount).toBe(1);
    const revokedCount = await prisma.refreshToken.count({
      where: { userId: first.user.id, revokedAt: { not: null } },
    });
    expect(revokedCount).toBe(1);
  });

  it("detects refresh-token reuse and revokes the entire family", async () => {
    const first = await signUp();

    await request(server())
      .post("/v1/auth/refresh")
      .send({ refreshToken: first.refreshToken })
      .expect(200);

    await request(server())
      .post("/v1/auth/refresh")
      .send({ refreshToken: first.refreshToken })
      .expect(401);

    const activeAfterReuse = await prisma.refreshToken.count({
      where: { userId: first.user.id, revokedAt: null },
    });
    expect(activeAfterReuse).toBe(0);
  });

  it("rejects refresh with an unknown/tampered token", async () => {
    await request(server())
      .post("/v1/auth/refresh")
      .send({ refreshToken: "not-a-real-token" })
      .expect(401);
  });

  // ===========================================================================
  // Round 4 (A1): signup with an email that already has a FINISHED account
  // (a live profile for its role) answers 409 ACCOUNT_EXISTS { role }, keeps
  // the code and the account as they were, and the same code then signs in.
  // ===========================================================================
  describe("signup with an email that already has an account (A1)", () => {
    const ADMIN_EMAIL = "auth-flow-admin@example.test";
    const OTHER_SIGNUP = { ...SIGNUP, fullName: "Somebody Else" };

    afterAll(async () => {
      await prisma.user.deleteMany({ where: { email: ADMIN_EMAIL } });
    });

    beforeEach(async () => {
      await prisma.emailOtp.deleteMany({ where: { email: ADMIN_EMAIL } });
      await prisma.authRateLimit.deleteMany({
        where: { key: { endsWith: ADMIN_EMAIL } },
      });
      await prisma.user.deleteMany({ where: { email: ADMIN_EMAIL } });
    });

    function verify(body: Record<string, unknown>) {
      return request(server()).post("/v1/auth/otp/verify").send(body);
    }

    /** Through the real funnel: sign up, confirm PRODUCER, create the profile. */
    async function finishedProducer(): Promise<TokenPair> {
      const created = await signUp();
      const role = await request(server())
        .post("/v1/auth/role")
        .set("Authorization", `Bearer ${created.accessToken}`)
        .send({ role: "PRODUCER", accountType: "AGENT_CLIENT" })
        .expect(200);
      const producer = role.body as TokenPair;
      await request(server())
        .post("/v1/producers/me")
        .set("Authorization", `Bearer ${producer.accessToken}`)
        .send({
          companyName: "Auth Flow Studio",
          companyType: "studio",
          city: "Cairo",
          governorate: "Cairo",
        })
        .expect(201);
      return producer;
    }

    async function finishedTalent(): Promise<TokenPair> {
      const created = await signUp();
      await prisma.user.update({
        where: { id: created.user.id },
        data: { roleConfirmedAt: new Date(), accountType: "ADULT_TALENT" },
      });
      await prisma.talentProfile.create({
        data: {
          userId: created.user.id,
          displayName: "Auth Flow",
          dob: new Date("1995-05-05T00:00:00.000Z"),
          gender: "FEMALE",
          city: "Cairo",
          governorate: "Cairo",
          categories: ["ACTOR"],
          languages: [],
          dialects: [],
          skills: [],
        },
      });
      return created;
    }

    it("answers 409 with the producer role, keeps the code and the name, then signs in with that code", async () => {
      const producer = await finishedProducer();
      const account = () =>
        prisma.user.findUniqueOrThrow({
          where: { email: EMAIL },
          include: { consents: true, producerProfile: true },
        });
      const before = await account();
      const code = await requestCode();
      const otpBefore = await prisma.emailOtp.findUniqueOrThrow({
        where: { email: EMAIL },
      });

      const refused = await verify({
        email: EMAIL,
        code,
        signup: OTHER_SIGNUP,
      }).expect(409);

      expect(refused.body.code).toBe("ACCOUNT_EXISTS");
      expect(refused.body.params).toEqual({ role: "PRODUCER" });
      // Not consumed, and the correct check left the attempt count as it was.
      const otpAfter = await prisma.emailOtp.findUniqueOrThrow({
        where: { email: EMAIL },
      });
      expect(otpAfter.attempts).toBe(otpBefore.attempts);
      // Nothing on the account moved: no name overwrite, no consent rows.
      expect(await account()).toEqual(before);
      expect(before.fullName).toBe("Auth Flow");

      const signedIn = await verify({ email: EMAIL, code }).expect(200);
      const pair = signedIn.body as TokenPair;
      expect(pair.user.id).toBe(producer.user.id);
      expect(pair.user.role).toBe("PRODUCER");
      expect(pair.isNewAccount).toBe(false);
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } }))
          .fullName,
      ).toBe("Auth Flow");

      // Now it is spent.
      await verify({ email: EMAIL, code }).expect(400);
    });

    it("answers 409 with the talent role for a finished talent account", async () => {
      const talent = await finishedTalent();
      const code = await requestCode();

      const refused = await verify({
        email: EMAIL,
        code,
        signup: OTHER_SIGNUP,
      }).expect(409);

      expect(refused.body.code).toBe("ACCOUNT_EXISTS");
      expect(refused.body.params).toEqual({ role: "TALENT" });
      const signedIn = await verify({ email: EMAIL, code }).expect(200);
      expect((signedIn.body as TokenPair).user.id).toBe(talent.user.id);
    });

    it("keeps the same-code retry working for someone who used the rest of the attempts on typos", async () => {
      await finishedProducer();
      const code = await requestCode();
      const wrong = code === "000000" ? "111111" : "000000";
      for (let i = 0; i < MAX_CODE_ATTEMPTS - 1; i++) {
        await verify({ email: EMAIL, code: wrong }).expect(400);
      }

      await verify({ email: EMAIL, code, signup: OTHER_SIGNUP }).expect(409);
      await verify({ email: EMAIL, code }).expect(200);
    });

    it("answers OTP_INVALID, not 409, to a wrong code — the 409 never reveals an email", async () => {
      await finishedProducer();
      const code = await requestCode();
      const wrong = code === "000000" ? "111111" : "000000";

      const res = await verify({
        email: EMAIL,
        code: wrong,
        signup: OTHER_SIGNUP,
      }).expect(400);

      expect(res.body.code).toBe("OTP_INVALID");
    });

    it("lets an account that never picked a role or made a profile sign up again", async () => {
      const first = await signUp();
      const code = await requestCode();

      const res = await verify({
        email: EMAIL,
        code,
        signup: OTHER_SIGNUP,
      }).expect(200);

      const pair = res.body as TokenPair;
      expect(pair.user.id).toBe(first.user.id);
      expect(pair.isNewAccount).toBe(false);
      // The consent is appended; the name typed this time replaces the
      // abandoned attempt's (round 4 set 2).
      const user = await prisma.user.findUniqueOrThrow({
        where: { email: EMAIL },
        include: { consents: true },
      });
      expect(user.consents).toHaveLength(4);
      expect(user.fullName).toBe(OTHER_SIGNUP.fullName);
    });

    it("lets an account that picked a role but never made the profile sign up again", async () => {
      const first = await signUp();
      await request(server())
        .post("/v1/auth/role")
        .set("Authorization", `Bearer ${first.accessToken}`)
        .send({ role: "PRODUCER", accountType: "AGENT_CLIENT" })
        .expect(200);
      const code = await requestCode();

      const res = await verify({
        email: EMAIL,
        code,
        signup: OTHER_SIGNUP,
      }).expect(200);

      expect((res.body as TokenPair).user.id).toBe(first.user.id);
    });

    it("keeps ADMIN_AUTH_REQUIRED for an admin address, and the code is spent as before", async () => {
      await prisma.user.create({
        data: {
          email: ADMIN_EMAIL,
          role: "ADMIN",
          roleConfirmedAt: new Date(),
          locale: "en",
          fullName: "Admin Person",
        },
      });
      const code = await requestCode(ADMIN_EMAIL);

      const res = await verify({
        email: ADMIN_EMAIL,
        code,
        signup: OTHER_SIGNUP,
      }).expect(403);

      expect(res.body.code).toBe("ADMIN_AUTH_REQUIRED");
      await verify({ email: ADMIN_EMAIL, code }).expect(400);
      const admin = await prisma.user.findUniqueOrThrow({
        where: { email: ADMIN_EMAIL },
      });
      expect(admin.fullName).toBe("Admin Person");
    });
  });
});
