// =============================================================================
// UX phase B4 — plans (FREE / PRO), no payment, end to end against Postgres.
//   GET /v1/me/plan          the account's plan
//   PUT /v1/me/plan          FREE only (PRO is 403 PLAN_PRO_STORE_ONLY since
//                            2026-12-22); idempotent; history + B5 tick on a change
//   PlanRepository.change    the locked write; PRO is set through it here, the
//                            way a confirmed store purchase will set it later
//   TokenPair.user.plan      on every mobile token answer (old readers ignore)
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import type { Prisma } from "@prisma/client";
import { LEGAL_DOC_VERSIONS, type ActionConsent } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { PlanRepository } from "../../src/modules/plan/plan.repository";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface Party {
  userId: string;
  token: string;
  refreshToken: string;
}

const V = "2026-12-21";
const CONFIRM = [{ kind: "PLAN_CONFIRMATION", version: V }];
const CONFIRM_ITEMS: ActionConsent[] = [
  { kind: "PLAN_CONFIRMATION", version: V },
];

describe("integration — plans (UX B4)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let plans: PlanRepository;
  let server: Server;
  let phoneSeq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    plans = ctx.app.get(PlanRepository);
    server = ctx.app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    for (let attempt = 1; ; attempt += 1) {
      try {
        await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
        return;
      } catch (err) {
        const deadlock = String(err).includes("40P01");
        if (!deadlock || attempt >= 5) throw err;
        await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    }
  });

  const nextPhone = () => `+2017${String(++phoneSeq).padStart(8, "0")}`;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function makeUser(
    role: "TALENT" | "PRODUCER" | "ADMIN",
    data: Partial<Prisma.UserUncheckedCreateInput> = {},
  ): Promise<Party> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role,
        roleConfirmedAt: new Date(),
        locale: "ar",
        ...data,
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role });
    return {
      userId: user.id,
      token: pair.accessToken,
      refreshToken: pair.refreshToken,
    };
  }

  const getPlan = (token: string) =>
    request(server).get("/v1/me/plan").set(auth(token));
  const putPlan = (token: string, body: unknown) =>
    request(server)
      .put("/v1/me/plan")
      .set(auth(token))
      .send(body as object);

  /** PRO the way a confirmed store purchase will set it: the locked write. */
  async function makePro(userId: string): Promise<string> {
    const row = await plans.change(userId, "PRO", { userId, items: [] });
    expect(row?.plan).toBe("PRO");
    return row!.planChangedAt!.toISOString();
  }

  const history = (userId: string) =>
    prisma.planChange.findMany({
      where: { userId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  const ticks = (userId: string) =>
    prisma.userConsent.findMany({ where: { userId } });

  describe.each(["TALENT", "PRODUCER"] as const)("a %s account", (role) => {
    it("starts FREE, never changed", async () => {
      const user = await makeUser(role);
      const res = await getPlan(user.token).expect(200);
      expect(res.body).toEqual({ plan: "FREE", planChangedAt: null });
    });

    it("refuses PRO (403 PLAN_PRO_STORE_ONLY), with or without the tick, and writes nothing", async () => {
      const user = await makeUser(role);
      for (const body of [
        { plan: "PRO", consents: CONFIRM },
        { plan: "PRO" },
      ]) {
        const res = await putPlan(user.token, body).expect(403);
        expect(res.body.code).toBe("PLAN_PRO_STORE_ONLY");
      }
      expect((await getPlan(user.token).expect(200)).body).toEqual({
        plan: "FREE",
        planChangedAt: null,
      });
      expect(await history(user.userId)).toHaveLength(0);
      expect(await ticks(user.userId)).toHaveLength(0);
    });

    it("lets a PRO account go back to FREE with history and the confirmation tick", async () => {
      const user = await makeUser(role);
      await makePro(user.userId);
      const before = Date.now();
      const down = await putPlan(user.token, {
        plan: "FREE",
        consents: CONFIRM,
      }).expect(200);
      expect(down.body.plan).toBe("FREE");
      const changedAt = new Date(down.body.planChangedAt as string).getTime();
      expect(changedAt).toBeGreaterThanOrEqual(before - 1000);
      expect((await getPlan(user.token).expect(200)).body).toEqual(down.body);

      const rows = await history(user.userId);
      expect(rows.map((r) => [r.fromPlan, r.toPlan])).toEqual([
        ["FREE", "PRO"],
        ["PRO", "FREE"],
      ]);
      expect(rows[1].createdAt.toISOString()).toBe(down.body.planChangedAt);

      const stored = await ticks(user.userId);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        doc: "PLAN_CONFIRMATION",
        version: V,
        locale: "ar",
        contextType: "PLAN_CHANGE",
        contextId: rows[1].id,
      });

      // The owner's consent list shows it with its context.
      const listed = await request(server)
        .get("/v1/me/consents")
        .set(auth(user.token))
        .expect(200);
      expect(listed.body.items).toEqual([
        expect.objectContaining({
          kind: "PLAN_CONFIRMATION",
          context: { type: "PLAN_CHANGE", id: rows[1].id },
        }),
      ]);
    });
  });

  it("is idempotent: FREE on a FREE account changes nothing and stores nothing", async () => {
    const user = await makeUser("PRODUCER");
    const free = await putPlan(user.token, {
      plan: "FREE",
      consents: CONFIRM,
    }).expect(200);
    expect(free.body).toEqual({ plan: "FREE", planChangedAt: null });
    expect(await history(user.userId)).toHaveLength(0);
    expect(await ticks(user.userId)).toHaveLength(0);
  });

  it("refuses PRO to an account that is already PRO too, and keeps its plan", async () => {
    const user = await makeUser("TALENT");
    const changedAt = await makePro(user.userId);
    const res = await putPlan(user.token, { plan: "PRO" }).expect(403);
    expect(res.body.code).toBe("PLAN_PRO_STORE_ONLY");
    expect((await getPlan(user.token).expect(200)).body).toEqual({
      plan: "PRO",
      planChangedAt: changedAt,
    });
    expect(await history(user.userId)).toHaveLength(1);
  });

  it("changes the plan without a tick (the tick is optional)", async () => {
    const user = await makeUser("PRODUCER");
    await makePro(user.userId);
    await putPlan(user.token, { plan: "FREE" }).expect(200);
    expect(await history(user.userId)).toHaveLength(2);
    expect(await ticks(user.userId)).toHaveLength(0);
  });

  describe("refusals (nothing is written)", () => {
    it("needs a token", async () => {
      await request(server).get("/v1/me/plan").expect(401);
      await request(server)
        .put("/v1/me/plan")
        .send({ plan: "PRO" })
        .expect(401);
    });

    it("refuses an admin (403) on both routes", async () => {
      const admin = await makeUser("ADMIN");
      expect((await getPlan(admin.token).expect(403)).body.code).toBe(
        "FORBIDDEN",
      );
      expect(
        (await putPlan(admin.token, { plan: "PRO" }).expect(403)).body.code,
      ).toBe("FORBIDDEN");
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: admin.userId },
      });
      expect(row.planChangedAt).toBeNull();
      expect(await history(admin.userId)).toHaveLength(0);
    });

    it("refuses a suspended account's change, but lets it read", async () => {
      const user = await makeUser("TALENT", {
        suspendedAt: new Date(),
        suspensionReason: "Spam",
      });
      const res = await putPlan(user.token, {
        plan: "PRO",
        consents: CONFIRM,
      }).expect(403);
      expect(res.body.code).toBe("ACCOUNT_SUSPENDED");
      expect((await getPlan(user.token).expect(200)).body.plan).toBe("FREE");
      expect(await history(user.userId)).toHaveLength(0);
      expect(await ticks(user.userId)).toHaveLength(0);
    });

    it.each([
      ["no plan", {}, "VALIDATION_FAILED"],
      ["an unknown plan", { plan: "GOLD" }, "VALIDATION_FAILED"],
      [
        "another action's tick",
        { plan: "PRO", consents: [{ kind: "REPORT_GOOD_FAITH", version: V }] },
        "CONSENT_KIND_NOT_ALLOWED",
      ],
      [
        "an unknown kind",
        { plan: "PRO", consents: [{ kind: "NOPE", version: V }] },
        "CONSENT_KIND_NOT_ALLOWED",
      ],
      [
        "an unknown version",
        {
          plan: "PRO",
          consents: [{ kind: "PLAN_CONFIRMATION", version: "1999-01-01" }],
        },
        "CONSENT_VERSION_UNKNOWN",
      ],
      [
        "the tick twice",
        { plan: "PRO", consents: [...CONFIRM, ...CONFIRM] },
        "VALIDATION_FAILED",
      ],
    ])("refuses %s with 400 %s", async (_label, body, code) => {
      const user = await makeUser("TALENT");
      const res = await putPlan(user.token, body).expect(400);
      expect(res.body.code).toBe(code);
      expect((await getPlan(user.token).expect(200)).body.plan).toBe("FREE");
      expect(await history(user.userId)).toHaveLength(0);
      expect(await ticks(user.userId)).toHaveLength(0);
    });

    it("rolls the change back when the tick cannot be stored", async () => {
      const user = await makeUser("PRODUCER");
      const changedAt = await makePro(user.userId);
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION ux_b4_refuse_consent() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'consent write refused (test)'; END $$`);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER ux_b4_refuse_consent BEFORE INSERT ON "UserConsent"
        FOR EACH ROW EXECUTE FUNCTION ux_b4_refuse_consent()`);
      try {
        await putPlan(user.token, { plan: "FREE", consents: CONFIRM }).expect(
          500,
        );
      } finally {
        await prisma.$executeRawUnsafe(
          'DROP TRIGGER ux_b4_refuse_consent ON "UserConsent"',
        );
        await prisma.$executeRawUnsafe("DROP FUNCTION ux_b4_refuse_consent()");
      }
      expect((await getPlan(user.token).expect(200)).body).toEqual({
        plan: "PRO",
        planChangedAt: changedAt,
      });
      expect(await history(user.userId)).toHaveLength(1);
    });
  });

  describe("races", () => {
    it("concurrent downgrades: one change, one tick", async () => {
      const user = await makeUser("TALENT");
      await makePro(user.userId);
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          putPlan(user.token, { plan: "FREE", consents: CONFIRM }),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      const times = new Set(results.map((r) => r.body.planChangedAt));
      expect(times.size).toBe(1);
      expect(await history(user.userId)).toHaveLength(2);
      expect(await ticks(user.userId)).toHaveLength(1);
    });

    // Ups and downs together go through the locked write itself, as a store
    // purchase and the app's FREE would meet.
    it("concurrent ups and downs: every change recorded once, in a chain", async () => {
      const user = await makeUser("PRODUCER");
      const sequence = ["PRO", "FREE", "PRO", "FREE", "PRO", "PRO", "FREE"];
      const results = await Promise.all(
        sequence.map((plan) =>
          plans.change(user.userId, plan as "FREE" | "PRO", {
            userId: user.userId,
            items: CONFIRM_ITEMS,
          }),
        ),
      );
      expect(results.every((r) => r !== null)).toBe(true);

      const rows = await history(user.userId);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0].fromPlan).toBe("FREE");
      for (let i = 1; i < rows.length; i += 1) {
        expect(rows[i].fromPlan).toBe(rows[i - 1].toPlan);
      }
      const final = await prisma.user.findUniqueOrThrow({
        where: { id: user.userId },
      });
      expect(final.plan).toBe(rows[rows.length - 1].toPlan);
      expect(final.planChangedAt?.toISOString()).toBe(
        rows[rows.length - 1].createdAt.toISOString(),
      );
      // One tick per change, each pointing at its own change.
      const stored = await ticks(user.userId);
      expect(new Set(stored.map((t) => t.contextId))).toEqual(
        new Set(rows.map((r) => r.id)),
      );
    });
  });

  describe("TokenPair.user (the account object old and new builds read)", () => {
    it("carries the plan on refresh, existing keys unchanged", async () => {
      const user = await makeUser("TALENT", { fullName: "Mona Zaki" });
      const first = await request(server)
        .post("/v1/auth/refresh")
        .send({ refreshToken: user.refreshToken })
        .expect(200);
      expect(first.body.user).toEqual({
        id: user.userId,
        role: "TALENT",
        roleConfirmed: true,
        locale: "ar",
        fullName: "Mona Zaki",
        email: null,
        // UX phase B1: on every token answer since sign-in codes.
        emailVerified: true,
        plan: "FREE",
        planChangedAt: null,
      });

      const changedAt = await makePro(user.userId);
      const second = await request(server)
        .post("/v1/auth/refresh")
        .send({ refreshToken: first.body.refreshToken })
        .expect(200);
      expect(second.body.user).toMatchObject({
        plan: "PRO",
        planChangedAt: changedAt,
      });
    });

    // A PRO account signing in again: the password and email-code doors
    // answer the same TokenPair, built by the same mapper.
    describe("signing in to a PRO account", () => {
      const PASSWORD = "correct horse battery";
      const EMAIL_PREFIX = `ux-b4-plan-${process.pid}-`;
      let emailSeq = 0;

      afterAll(async () => {
        await prisma.emailOtp.deleteMany({
          where: { email: { startsWith: EMAIL_PREFIX } },
        });
        await prisma.authRateLimit.deleteMany({
          where: { key: { contains: EMAIL_PREFIX } },
        });
      });

      async function proAccount(): Promise<{
        email: string;
        changedAt: string;
      }> {
        const email = `${EMAIL_PREFIX}${++emailSeq}@example.test`;
        const signup = await request(server)
          .post("/v1/auth/password/signup")
          .send({
            email,
            password: PASSWORD,
            role: "PRODUCER",
            consent: {
              termsVersion: LEGAL_DOC_VERSIONS.TERMS,
              privacyVersion: LEGAL_DOC_VERSIONS.PRIVACY,
              locale: "en",
            },
          })
          .expect(200);
        expect(signup.body.user).toMatchObject({
          plan: "FREE",
          planChangedAt: null,
        });
        // A finished account: the email-code door asks a profile-less one
        // to sign up instead of signing it in.
        await prisma.producerProfile.create({
          data: {
            userId: signup.body.user.id as string,
            companyName: "Nile Studio",
            companyType: "PRODUCTION_HOUSE",
            city: "Cairo",
            governorate: "Cairo",
          },
        });
        const changedAt = await makePro(signup.body.user.id as string);
        return { email, changedAt };
      }

      it("password sign-in answers the plan", async () => {
        const { email, changedAt } = await proAccount();
        const res = await request(server)
          .post("/v1/auth/password/login")
          .send({ email, password: PASSWORD })
          .expect(200);
        expect(res.body.isNewAccount).toBe(false);
        expect(res.body.user).toMatchObject({
          role: "PRODUCER",
          plan: "PRO",
          planChangedAt: changedAt,
        });
      });

      it("email-code sign-in answers the plan", async () => {
        const { email, changedAt } = await proAccount();
        await request(server)
          .post("/v1/auth/otp/request")
          .send({ email })
          .expect(204);
        const res = await request(server)
          .post("/v1/auth/otp/verify")
          .send({ email, code: ctx.email.lastCodeFor(email) })
          .expect(200);
        expect(res.body.isNewAccount).toBe(false);
        expect(res.body.user).toMatchObject({
          role: "PRODUCER",
          plan: "PRO",
          planChangedAt: changedAt,
        });
      });
    });
  });

  describe("migration", () => {
    it("gives a row written without the new columns FREE and no change time", async () => {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "User" ("id", "phone", "role", "updatedAt")
         VALUES ('legacy-user', $1, 'TALENT', now())`,
        nextPhone(),
      );
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: "legacy-user" },
      });
      expect(row).toMatchObject({ plan: "FREE", planChangedAt: null });
    });

    it("refuses a history row that does not change the plan", async () => {
      const user = await makeUser("TALENT");
      await expect(
        prisma.planChange.create({
          data: { userId: user.userId, fromPlan: "PRO", toPlan: "PRO" },
        }),
      ).rejects.toThrow(/PlanChange_changes_plan_check/);
    });

    it("drops the history with the account (cascade)", async () => {
      const user = await makeUser("PRODUCER");
      await makePro(user.userId);
      await prisma.user.delete({ where: { id: user.userId } });
      expect(await history(user.userId)).toHaveLength(0);
    });
  });
});
