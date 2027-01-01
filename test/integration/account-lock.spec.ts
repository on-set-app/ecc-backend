import request from "supertest";
import type { TokenPair } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Account lock — regression for F-03 / F-19 / T-32 (2026-09-11 QA pass) under
// decision H: "delete my account" locks the account immediately, an admin
// can restore it, the erasure job (D4) removes it later.
// Before Q1.2 a deleted talent kept writing until the access token expired
// and simply logged back in through the OTP door with the profile intact.
//
// Update 5: signing in within the week restores the account on purpose (the
// door says so with accountRestored); past the week the door is locked and
// only an admin can bring it back. The full matrix is in
// account-deletion.spec.ts.
// =============================================================================

const EMAIL = "account-lock@example.test";
const NORMALIZED = "+201077700100";
const ADMIN_PHONE = "+201077700101";

describe("integration — account lock (delete → refused → restore → back)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;

  const server = () => ctx.app.getHttpServer();

  async function otpLogin(): Promise<request.Response> {
    await request(server())
      .post("/v1/auth/otp/request")
      .send({ email: EMAIL })
      .expect(204);
    const code = ctx.email.lastCodeFor(EMAIL);
    return request(server())
      .post("/v1/auth/otp/verify")
      .send({ email: EMAIL, code });
  }

  async function mintAdmin(): Promise<string> {
    const admin = await prisma.user.create({
      data: {
        phone: ADMIN_PHONE,
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    return (await tokens.issuePair({ userId: admin.id, role: "ADMIN" }))
      .accessToken;
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
  });

  afterAll(async () => {
    await prisma.refreshToken.deleteMany({
      where: { user: { phone: { in: [NORMALIZED, ADMIN_PHONE] } } },
    });
    await prisma.auditLog.deleteMany({
      where: { action: "admin.user_restore" },
    });
    await prisma.user.deleteMany({
      where: { phone: { in: [NORMALIZED, ADMIN_PHONE] } },
    });
    await ctx.close();
  });

  beforeEach(async () => {
    ctx.email.clear();
    await prisma.emailOtp.deleteMany({ where: { email: EMAIL } });
    await prisma.authRateLimit.deleteMany({
      where: { key: { endsWith: EMAIL } },
    });
    await prisma.refreshToken.deleteMany({
      where: { user: { phone: { in: [NORMALIZED, ADMIN_PHONE] } } },
    });
    await prisma.user.deleteMany({
      where: { phone: { in: [NORMALIZED, ADMIN_PHONE] } },
    });
    // An existing (finished) account: email login never creates one without
    // consent, and since round 4 set 2 a row with no live profile answers
    // SIGNUP_REQUIRED instead of signing in.
    await prisma.user.create({
      data: {
        phone: NORMALIZED,
        email: EMAIL,
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "ar",
        talentProfile: {
          create: {
            displayName: "Account Lock",
            dob: new Date("1995-05-05T00:00:00.000Z"),
            gender: "FEMALE",
            city: "Cairo",
            governorate: "Cairo",
            categories: ["ACTOR"],
            languages: [],
            dialects: [],
            skills: [],
          },
        },
      },
    });
  });

  it("locks the account on the next request, refuses the email-code door, and an admin can restore it", async () => {
    const login = await otpLogin();
    expect(login.status).toBe(200);
    const pair = login.body as TokenPair;
    const bearer = `Bearer ${pair.accessToken}`;

    await request(server())
      .get("/v1/notifications/me/unread-count")
      .set("Authorization", bearer)
      .expect(200);

    await request(server())
      .delete("/v1/me")
      .set("Authorization", bearer)
      .expect(204);

    // Same still-valid access token: refused immediately, not at expiry.
    await request(server())
      .get("/v1/notifications/me/unread-count")
      .set("Authorization", bearer)
      .expect(401);
    await request(server())
      .patch("/v1/me/locale")
      .set("Authorization", bearer)
      .send({ locale: "en" })
      .expect(401);

    // Sessions are gone too, and the refresh names the lock rather than
    // reporting token reuse (QA 2026-11-02).
    const refresh = await request(server())
      .post("/v1/auth/refresh")
      .send({ refreshToken: pair.refreshToken })
      .expect(403);
    expect(refresh.body.code).toBe("ACCOUNT_LOCKED");

    const user = await prisma.user.findUniqueOrThrow({
      where: { phone: NORMALIZED },
    });
    expect(user.deletedAt).not.toBeNull();

    // Past the restore week the OTP door names the lock instead of minting a
    // fresh session.
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await prisma.user.update({
      where: { id: user.id },
      data: { deletedAt: eightDaysAgo },
    });
    await prisma.talentProfile.update({
      where: { userId: user.id },
      data: { deletedAt: eightDaysAgo },
    });
    const locked = await otpLogin();
    expect(locked.status).toBe(403);
    expect(locked.body.code).toBe("ACCOUNT_LOCKED");

    // Support restores it from the back office...
    const adminToken = await mintAdmin();
    const restored = await request(server())
      .post(`/v1/admin/users/${user.id}/restore`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(restored.body.deletedAt).toBeNull();
    expect(
      await prisma.auditLog.count({
        where: { action: "admin.user_restore", subjectId: user.id },
      }),
    ).toBe(1);

    // ...a second restore is a conflict, not a silent no-op...
    await request(server())
      .post(`/v1/admin/users/${user.id}/restore`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(409);

    // ...and the person signs in again as themselves.
    const backIn = await otpLogin();
    expect(backIn.status).toBe(200);
    const back = backIn.body as TokenPair;
    expect(back.user.id).toBe(user.id);
    expect(back.accountRestored).toBeUndefined();
    await request(server())
      .get("/v1/notifications/me/unread-count")
      .set("Authorization", `Bearer ${back.accessToken}`)
      .expect(200);
  });

  it("within the week the email-code door restores the account and says so", async () => {
    const login = await otpLogin();
    const pair = login.body as TokenPair;
    await request(server())
      .delete("/v1/me")
      .set("Authorization", `Bearer ${pair.accessToken}`)
      .expect(204);

    const backIn = await otpLogin();
    expect(backIn.status).toBe(200);
    const back = backIn.body as TokenPair;
    expect(back.user.id).toBe(pair.user.id);
    expect(back.accountRestored).toBe(true);
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: pair.user.id },
      include: { talentProfile: true },
    });
    expect(user.deletedAt).toBeNull();
    expect(user.talentProfile?.deletedAt).toBeNull();
    await request(server())
      .get("/v1/notifications/me/unread-count")
      .set("Authorization", `Bearer ${back.accessToken}`)
      .expect(200);
  });
});
