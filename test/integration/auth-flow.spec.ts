import request from "supertest";
import { LEGAL_DOC_VERSIONS, type TokenPair } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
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
});
