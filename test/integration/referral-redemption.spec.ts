import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import request from "supertest";

import {
  CLIENT_IP_HEADER,
  PROXY_SECRET_HEADER,
} from "../../src/common/middleware/client-ip.middleware";
import { AppConfigService } from "../../src/config/config.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { ReferralRedemptionService } from "../../src/modules/referral/referral-redemption.service";
import {
  REFERRAL_CHECK_INVALID_PER_HOUR,
  REFERRAL_RATE_LIMIT_SCOPES,
} from "../../src/modules/referral/referral.constants";
import { ReferralFixtures } from "../helpers/referral";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Talent referral program — POST /v1/auth/role takes the seat (contract §4).
// =============================================================================

const PREFIX = `refred-${process.pid}-`;
const P = `RED${process.pid}`;
const CAMPAIGN = `${P}CAMP`;
const PROXY_SECRET = "referral-redemption-proxy-secret-0123456789";
// TEST-NET-3, one address per test (the role call's per-IP code limit).
const IP_PREFIX = "203.0.113.";

describe("integration — referral redemption on POST /v1/auth/role", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let fx: ReferralFixtures;
  let n = 0;
  let ipSeq = 0;
  let ip: string;
  // The app's own URL. Handed the bare server, supertest starts a listener per
  // request on it and closes the server when that response ends, so in the
  // parallel cases below the first reply shut the server on the others
  // (ECONNREFUSED). One listener for the whole file, as client-links.spec.ts.
  let baseUrl: string;
  const nextCode = () => `${P}C${++n}`;

  beforeAll(async () => {
    const config = AppConfigService.fromProcessEnv({
      ...process.env,
      PROXY_SHARED_SECRET: PROXY_SECRET,
    });
    ctx = await createTestApp((b) =>
      b.overrideProvider(AppConfigService).useValue(config),
    );
    const server = ctx.app.getHttpServer() as Server;
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    prisma = ctx.app.get(PrismaService);
    fx = new ReferralFixtures(prisma, ctx, PREFIX);
    await fx.sweep([CAMPAIGN]);
  });

  afterAll(async () => {
    await fx.sweep([CAMPAIGN]);
    await prisma.authRateLimit.deleteMany({
      where: { key: { contains: `:${IP_PREFIX}` } },
    });
    await ctx.close();
  });

  beforeEach(async () => {
    ip = `${IP_PREFIX}${++ipSeq}`;
    await fx.resetSwitch();
  });

  /** POST /v1/auth/role as `user`; await it, or `.expect(status)`. */
  function role(
    user: { id: string; role: "TALENT" | "PRODUCER" | "ADMIN" },
    body: Record<string, unknown>,
    from = ip,
  ) {
    const send = async () =>
      request(baseUrl)
        .post("/v1/auth/role")
        .set(CLIENT_IP_HEADER, from)
        .set(PROXY_SECRET_HEADER, PROXY_SECRET)
        .set("Authorization", await fx.bearer(user))
        .send(body);
    const pending = send();
    return Object.assign(pending, {
      expect: async (status: number) => {
        const res = await pending;
        if (res.status !== status) {
          throw new Error(
            `expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
          );
        }
        return res;
      },
    });
  }

  async function inviterWithCode(over = {}) {
    const owner = await fx.talent("Mona Hassan");
    const code = await fx.personalCode(owner.id, nextCode(), over);
    return { owner, code };
  }

  const usesOf = async (id: string) =>
    (await prisma.referralCode.findUniqueOrThrow({ where: { id } })).usesCount;

  describe("switch on", () => {
    beforeEach(() => fx.setSwitch({ talentReferralRequired: true }));

    it("refuses a talent with no code: REFERRAL_CODE_REQUIRED, nothing written", async () => {
      const user = await fx.newSignup();
      const res = await role(user, { role: "TALENT" }).expect(400);
      expect(res.body.code).toBe("REFERRAL_CODE_REQUIRED");
      const after = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(after.roleConfirmedAt).toBeNull();
    });

    it("takes a seat and links the inviter in one write", async () => {
      const { owner, code } = await inviterWithCode();
      const user = await fx.newSignup();
      const res = await role(user, {
        role: "TALENT",
        accountType: "ADULT_TALENT",
        referralCode: `onset-${code.code.toLowerCase()}`,
        deviceId: "device-a",
      }).expect(200);
      expect(res.body.user.roleConfirmed).toBe(true);
      expect(await usesOf(code.id)).toBe(1);
      const after = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        include: { referralRedemption: true },
      });
      expect(after.referredByUserId).toBe(owner.id);
      expect(after.referralCodeId).toBe(code.id);
      expect(after.referralRedemption).toMatchObject({
        codeId: code.id,
        inviterUserId: owner.id,
        deviceId: "device-a",
        flagged: false,
        qualifiedAt: null,
      });
    });

    it("a campaign code links no inviter", async () => {
      const code = await prisma.referralCode.create({
        data: { code: CAMPAIGN, kind: "CAMPAIGN", label: "x", maxUses: 3 },
      });
      const user = await fx.newSignup();
      await role(user, { role: "TALENT", referralCode: CAMPAIGN }).expect(200);
      const after = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(after.referredByUserId).toBeNull();
      expect(after.referralCodeId).toBe(code.id);
    });

    it("is idempotent: a second call never takes a second seat", async () => {
      const { code } = await inviterWithCode();
      const user = await fx.newSignup();
      await role(user, { role: "TALENT", referralCode: code.code }).expect(200);
      await role(user, { role: "TALENT", referralCode: code.code }).expect(200);
      await role(user, { role: "TALENT" }).expect(200);
      expect(await usesOf(code.id)).toBe(1);
      expect(
        await prisma.referralRedemption.count({ where: { userId: user.id } }),
      ).toBe(1);
    });

    it("parallel calls by one user take one seat", async () => {
      const { code } = await inviterWithCode();
      const user = await fx.newSignup();
      const results = await Promise.all(
        [0, 1, 2, 3].map(() =>
          role(user, { role: "TALENT", referralCode: code.code }),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      expect(await usesOf(code.id)).toBe(1);
    });

    it("identical calls by one user racing for the last seat all succeed with one seat", async () => {
      for (let round = 0; round < 3; round += 1) {
        const { code } = await inviterWithCode({ usesCount: 4 });
        const user = await fx.newSignup();
        const results = await Promise.all(
          [0, 1, 2, 3].map(() =>
            role(user, {
              role: "TALENT",
              referralCode: code.code,
              deviceId: "same-phone",
            }),
          ),
        );
        expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
        expect(await usesOf(code.id)).toBe(5);
        expect(
          await prisma.referralRedemption.count({ where: { codeId: code.id } }),
        ).toBe(1);
      }
    });

    it("with one seat left, exactly one of many racing sign-ups gets it", async () => {
      const { code } = await inviterWithCode({ usesCount: 4 });
      const users = await Promise.all(
        [0, 1, 2, 3, 4].map(() => fx.newSignup()),
      );
      const results = await Promise.all(
        users.map((u) => role(u, { role: "TALENT", referralCode: code.code })),
      );
      const ok = results.filter((r) => r.status === 200);
      const refused = results.filter((r) => r.status === 400);
      expect(ok).toHaveLength(1);
      expect(refused).toHaveLength(4);
      for (const r of refused) {
        expect(r.body.code).toBe("REFERRAL_CODE_INVALID");
        expect(r.body.details).toMatchObject({ reason: "USED_UP" });
        expect(r.body.params).toMatchObject({ reason: "USED_UP" });
      }
      expect(await usesOf(code.id)).toBe(5);
      expect(
        await prisma.referralRedemption.count({ where: { codeId: code.id } }),
      ).toBe(1);
      // The losers' roles were not confirmed.
      const confirmed = await prisma.user.count({
        where: {
          id: { in: users.map((u) => u.id) },
          roleConfirmedAt: { not: null },
        },
      });
      expect(confirmed).toBe(1);
    });

    it.each([
      ["NOT_FOUND", "NOSUCH1", {}],
      ["USED_UP", null, { usesCount: 5 }],
      ["EXPIRED", null, { expiresAt: new Date(Date.now() - 1000) }],
      ["REVOKED", null, { status: "REVOKED" }],
      ["PAUSED", null, { status: "PAUSED" }],
    ] as const)(
      "refuses an unusable code: REFERRAL_CODE_INVALID %s",
      async (reason, raw, over) => {
        const { code } = await inviterWithCode(over);
        const user = await fx.newSignup();
        const res = await role(user, {
          role: "TALENT",
          referralCode: raw ?? code.code,
        }).expect(400);
        expect(res.body.code).toBe("REFERRAL_CODE_INVALID");
        expect(res.body.details.reason).toBe(reason);
        const after = await prisma.user.findUniqueOrThrow({
          where: { id: user.id },
        });
        expect(after.roleConfirmedAt).toBeNull();
      },
    );

    it("PAUSED carries the global message", async () => {
      const message = { en: "Paused", ar: "متوقفين" };
      await fx.setSwitch({
        talentReferralRequired: true,
        referralsPaused: true,
        referralsPausedMessage: message,
      });
      const { code } = await inviterWithCode();
      const user = await fx.newSignup();
      const res = await role(user, {
        role: "TALENT",
        referralCode: code.code,
      }).expect(400);
      expect(res.body.details).toEqual({
        reason: "PAUSED",
        pausedMessage: message,
      });
    });

    it("refuses a personal code whose owner never made a talent profile: REVOKED", async () => {
      // Every new account is TALENT with no profile: its code must not work.
      const owner = await fx.newSignup();
      const code = await fx.personalCode(owner.id, nextCode());
      const user = await fx.newSignup();
      const res = await role(user, {
        role: "TALENT",
        referralCode: code.code,
      }).expect(400);
      expect(res.body.details.reason).toBe("REVOKED");
      expect(await usesOf(code.id)).toBe(0);
    });

    it("your own personal code reads as NOT_FOUND", async () => {
      const user = await fx.newSignup();
      const own = await fx.personalCode(user.id, nextCode());
      const res = await role(user, {
        role: "TALENT",
        referralCode: own.code,
      }).expect(400);
      expect(res.body.details.reason).toBe("NOT_FOUND");
    });

    it("refuses a disposable email: EMAIL_NOT_ALLOWED", async () => {
      const { code } = await inviterWithCode();
      const user = await prisma.user.create({
        data: { email: `${PREFIX}x@mailinator.com`, role: "TALENT" },
      });
      const res = await role(user, {
        role: "TALENT",
        referralCode: code.code,
      }).expect(400);
      expect(res.body.code).toBe("EMAIL_NOT_ALLOWED");
      expect(await usesOf(code.id)).toBe(0);
      await prisma.user.delete({ where: { id: user.id } });
    });

    it("flags a sign-up from an install the inviter opened Invite friends on", async () => {
      const { owner, code } = await inviterWithCode();
      await request(baseUrl)
        .get("/v1/me/referrals")
        .set(CLIENT_IP_HEADER, ip)
        .set(PROXY_SECRET_HEADER, PROXY_SECRET)
        .set("Authorization", await fx.bearer(owner))
        .set("X-Device-Id", `${PREFIX}inviter-install`)
        .expect(200);
      const user = await fx.newSignup();
      await role(user, {
        role: "TALENT",
        referralCode: code.code,
        deviceId: `${PREFIX}inviter-install`,
      }).expect(200);
      const r = await prisma.referralRedemption.findUniqueOrThrow({
        where: { userId: user.id },
      });
      expect(r.flagged).toBe(true);
      expect(await usesOf(code.id)).toBe(1);
    });

    it("no longer compares the install id with the inviter's push tokens", async () => {
      const { owner, code } = await inviterWithCode();
      await prisma.deviceToken.create({
        data: {
          userId: owner.id,
          token: `${PREFIX}inviter-push`,
          platform: "IOS",
        },
      });
      const user = await fx.newSignup();
      await role(user, {
        role: "TALENT",
        referralCode: code.code,
        deviceId: `${PREFIX}inviter-push`,
      }).expect(200);
      const r = await prisma.referralRedemption.findUniqueOrThrow({
        where: { userId: user.id },
      });
      expect(r.flagged).toBe(false);
      await prisma.deviceToken.deleteMany({ where: { userId: owner.id } });
    });

    it("flags a sign-up from the device of the inviter's own redemption", async () => {
      const { owner, code } = await inviterWithCode();
      const upstream = await fx.personalCode(
        (await fx.talent()).id,
        nextCode(),
      );
      await prisma.referralRedemption.create({
        data: { codeId: upstream.id, userId: owner.id, deviceId: "shared-dev" },
      });
      const user = await fx.newSignup();
      await role(user, {
        role: "TALENT",
        referralCode: code.code,
        deviceId: "shared-dev",
      }).expect(200);
      const r = await prisma.referralRedemption.findUniqueOrThrow({
        where: { userId: user.id },
      });
      expect(r.flagged).toBe(true);
    });

    it(`refuses 429 after ${REFERRAL_CHECK_INVALID_PER_HOUR} invalid codes per user, valid codes included`, async () => {
      const { code } = await inviterWithCode();
      const user = await fx.newSignup();
      for (let i = 0; i < REFERRAL_CHECK_INVALID_PER_HOUR; i += 1) {
        // A new IP each time: only the user bucket fills.
        const res = await role(
          user,
          { role: "TALENT", referralCode: `WRONG${i}` },
          `${IP_PREFIX}${100 + i}`,
        ).expect(400);
        expect(res.body.code).toBe("REFERRAL_CODE_INVALID");
      }
      const limited = await role(
        user,
        { role: "TALENT", referralCode: code.code },
        `${IP_PREFIX}120`,
      ).expect(429);
      expect(limited.body.code).toBe("OTP_TOO_MANY_ATTEMPTS");
      expect(limited.body.params.retryAfterSeconds).toBeGreaterThan(0);
      expect(await usesOf(code.id)).toBe(0);
      // Another user from a fresh IP is unaffected.
      await role(await fx.newSignup(), {
        role: "TALENT",
        referralCode: code.code,
      }).expect(200);
      await prisma.authRateLimit.deleteMany({
        where: {
          key: `${REFERRAL_RATE_LIMIT_SCOPES.ROLE_USER}:${user.id}`,
        },
      });
    });

    it(`refuses 429 after ${REFERRAL_CHECK_INVALID_PER_HOUR} invalid codes per IP across users`, async () => {
      for (let i = 0; i < REFERRAL_CHECK_INVALID_PER_HOUR; i += 1) {
        await role(await fx.newSignup(), {
          role: "TALENT",
          referralCode: `BAD${i}`,
        }).expect(400);
      }
      const { code } = await inviterWithCode();
      await role(await fx.newSignup(), {
        role: "TALENT",
        referralCode: code.code,
      }).expect(429);
      // A missing code is not a lookup and is not limited.
      const res = await role(await fx.newSignup(), { role: "TALENT" }).expect(
        400,
      );
      expect(res.body.code).toBe("REFERRAL_CODE_REQUIRED");
    });

    it("ignores the fields for a producer: nothing asked, nothing taken", async () => {
      const { code } = await inviterWithCode();
      const user = await fx.newSignup();
      await role(user, { role: "PRODUCER" }).expect(200);
      const other = await fx.newSignup();
      await role(other, { role: "PRODUCER", referralCode: code.code }).expect(
        200,
      );
      expect(await usesOf(code.id)).toBe(0);
    });

    it("never asks an existing talent", async () => {
      const talent = await fx.talent();
      await role(talent, { role: "TALENT" }).expect(200);
    });

    it("lets a confirmed talent without a profile redeem on a later call", async () => {
      const { code } = await inviterWithCode();
      const user = await fx.newSignup({ roleConfirmedAt: new Date() });
      await role(user, { role: "TALENT" }).expect(400);
      await role(user, { role: "TALENT", referralCode: code.code }).expect(200);
      expect(await usesOf(code.id)).toBe(1);
    });

    it("never asks a talent confirmed before the switch went on, but still takes a valid code", async () => {
      const user = await fx.newSignup({
        roleConfirmedAt: new Date(Date.now() - 60_000),
      });
      await fx.setSwitch({ talentReferralRequired: true });
      await role(user, { role: "TALENT" }).expect(200);
      await role(user, { role: "TALENT", referralCode: "NOPE" }).expect(200);
      const { code } = await inviterWithCode();
      await role(user, { role: "TALENT", referralCode: code.code }).expect(200);
      expect(await usesOf(code.id)).toBe(1);
    });

    it("still asks a producer confirmed before the switch who becomes a talent", async () => {
      const user = await fx.newSignup({
        role: "PRODUCER",
        roleConfirmedAt: new Date(Date.now() - 60_000),
      });
      await fx.setSwitch({ talentReferralRequired: true });
      const res = await role(user, { role: "TALENT" }).expect(400);
      expect(res.body.code).toBe("REFERRAL_CODE_REQUIRED");
    });

    it("releases the seat when the user switches to PRODUCER before the profile", async () => {
      const { code } = await inviterWithCode();
      const user = await fx.newSignup();
      await role(user, { role: "TALENT", referralCode: code.code }).expect(200);
      expect(await usesOf(code.id)).toBe(1);
      await role(user, { role: "PRODUCER" }).expect(200);
      expect(await usesOf(code.id)).toBe(0);
      const after = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        include: { referralRedemption: true },
      });
      expect(after.referralRedemption).toBeNull();
      expect(after.referredByUserId).toBeNull();
      expect(after.referralCodeId).toBeNull();
    });
  });

  describe("seat release (leaving TALENT)", () => {
    it("keeps the seat when the user had a talent profile, even a deleted one", async () => {
      const { code } = await inviterWithCode();
      const user = await fx.talent("Left Talent");
      await prisma.referralRedemption.create({
        data: { codeId: code.id, userId: user.id },
      });
      await prisma.referralCode.update({
        where: { id: code.id },
        data: { usesCount: 1 },
      });
      await prisma.talentProfile.update({
        where: { userId: user.id },
        data: { deletedAt: new Date() },
      });
      await role(user, { role: "PRODUCER" }).expect(200);
      expect(await usesOf(code.id)).toBe(1);
      expect(
        await prisma.referralRedemption.count({ where: { userId: user.id } }),
      ).toBe(1);
    });

    it("keeps the seat of a qualified redemption", async () => {
      const { code } = await inviterWithCode({ usesCount: 1 });
      const user = await fx.newSignup({ roleConfirmedAt: new Date() });
      await prisma.referralRedemption.create({
        data: { codeId: code.id, userId: user.id, qualifiedAt: new Date() },
      });
      await role(user, { role: "PRODUCER" }).expect(200);
      expect(await usesOf(code.id)).toBe(1);
    });

    it("a racing TALENT+code call and PRODUCER call never leave a producer holding a seat", async () => {
      for (let round = 0; round < 6; round += 1) {
        const { code } = await inviterWithCode();
        const user = await fx.newSignup();
        const calls = [
          role(user, { role: "TALENT", referralCode: code.code }),
          role(user, { role: "PRODUCER" }),
        ];
        if (round % 2) calls.reverse();
        const results = await Promise.all(calls);
        expect(results.map((r) => r.status)).toEqual([200, 200]);
        const after = await prisma.user.findUniqueOrThrow({
          where: { id: user.id },
          include: { referralRedemption: true },
        });
        const held = after.referralRedemption !== null;
        expect(await usesOf(code.id)).toBe(held ? 1 : 0);
        if (after.role === "PRODUCER") expect(held).toBe(false);
        else expect(held).toBe(true);
      }
    });
  });

  describe("the seat write re-checks the code inside the transaction", () => {
    async function preparedPlan() {
      const { owner, code } = await inviterWithCode();
      const user = await fx.newSignup();
      const plan = await ctx.app.get(ReferralRedemptionService).prepare({
        userId: user.id,
        email: user.email,
        talentConfirmedAt: null,
        referralCode: code.code,
      });
      expect(plan).not.toBeNull();
      return { owner, code, user, plan: plan! };
    }

    const redeem = (
      userId: string,
      plan: Parameters<ReferralRedemptionService["redeemInTx"]>[2],
    ) =>
      prisma.$transaction((tx) =>
        ctx.app.get(ReferralRedemptionService).redeemInTx(tx, userId, plan),
      );

    beforeEach(() => fx.setSwitch({ talentReferralRequired: true }));

    it("refuses REVOKED when the owner was suspended after the check", async () => {
      const { owner, code, user, plan } = await preparedPlan();
      await prisma.user.update({
        where: { id: owner.id },
        data: { suspendedAt: new Date() },
      });
      await expect(redeem(user.id, plan)).rejects.toMatchObject({
        code: "REFERRAL_CODE_INVALID",
        details: { reason: "REVOKED" },
      });
      expect(await usesOf(code.id)).toBe(0);
      expect(
        await prisma.referralRedemption.count({ where: { userId: user.id } }),
      ).toBe(0);
    });

    it("refuses PAUSED when referrals were paused after the check", async () => {
      const { code, user, plan } = await preparedPlan();
      await fx.setSwitch({
        talentReferralRequired: true,
        referralsPaused: true,
      });
      await expect(redeem(user.id, plan)).rejects.toMatchObject({
        code: "REFERRAL_CODE_INVALID",
        details: { reason: "PAUSED" },
      });
      expect(await usesOf(code.id)).toBe(0);
    });

    it("with the switch off takes nothing and writes nothing", async () => {
      const { owner, code, user, plan } = await preparedPlan();
      await prisma.user.update({
        where: { id: owner.id },
        data: { deletedAt: new Date() },
      });
      expect(await redeem(user.id, { ...plan, required: false })).toBe(false);
      expect(await usesOf(code.id)).toBe(0);
      expect(
        await prisma.referralRedemption.count({ where: { userId: user.id } }),
      ).toBe(0);
    });
  });

  describe("switch off (the default)", () => {
    it("sets the role as today with no code", async () => {
      const user = await fx.newSignup();
      await role(user, { role: "TALENT" }).expect(200);
    });

    it("ignores an invalid code", async () => {
      const { code } = await inviterWithCode({ usesCount: 5 });
      const user = await fx.newSignup();
      await role(user, { role: "TALENT", referralCode: code.code }).expect(200);
      await role(await fx.newSignup(), {
        role: "TALENT",
        referralCode: "NOPE",
      }).expect(200);
      expect(await usesOf(code.id)).toBe(5);
    });

    it("still records a valid code", async () => {
      const { code } = await inviterWithCode();
      const user = await fx.newSignup();
      await role(user, { role: "TALENT", referralCode: code.code }).expect(200);
      expect(await usesOf(code.id)).toBe(1);
    });

    it("does not refuse a disposable email", async () => {
      const user = await prisma.user.create({
        data: { email: `${PREFIX}y@yopmail.com`, role: "TALENT" },
      });
      await role(user, { role: "TALENT" }).expect(200);
      await prisma.refreshToken.deleteMany({ where: { userId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    });
  });
});
