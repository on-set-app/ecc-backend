import type { AccountCodePurpose } from "@prisma/client";

import { AppConfigService } from "../../src/config/config.service";
import type { AppConfig } from "../../src/config/env.schema";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { AccountCodeService } from "../../src/modules/auth/account-code/account-code.service";
import {
  CODE_GUESS_FAILURES_PER_HOUR,
  MAX_CODE_ATTEMPTS,
  RATE_LIMIT_SCOPES,
} from "../../src/modules/auth/otp/otp.constants";
import {
  createTestApp,
  CapturingEmail,
  type TestApp,
} from "../helpers/test-app";

// =============================================================================
// UX phase B1 — AccountCodeService on Postgres: the 6-digit codes of a
// password reset and an email verification. The cooldown, the attempt cap,
// single use and the wrong-code budget are statements, so they run against a
// real database, with parallel calls where a race matters.
// =============================================================================

const SUBJECT = `acs-spec-${process.pid}-`;
const COOLDOWN_SECONDS = 30;
const PURPOSE: AccountCodePurpose = "EMAIL_VERIFICATION";

/** AccountCodeService on a clock the test sets (the `now()` seam). */
class ClockedAccountCodeService extends AccountCodeService {
  at: number | null = null;

  protected override now(): Date {
    return this.at === null ? new Date() : new Date(this.at);
  }
}

describe("integration — AccountCodeService on Postgres (UX phase B1)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let seq = 0;
  let userId: string;
  let email: string;
  let service: ClockedAccountCodeService;
  let mail: CapturingEmail;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: SUBJECT } } });
    await prisma.authRateLimit.deleteMany({
      where: { key: { contains: SUBJECT } },
    });
    await ctx.close();
  });

  beforeEach(async () => {
    seq += 1;
    email = `${SUBJECT}${seq}@example.test`;
    const user = await prisma.user.create({
      data: { email, role: "TALENT", fullName: "Code Spec" },
    });
    userId = user.id;
    const base = ctx.app.get(AppConfigService);
    // The service reads only `otp`.
    const config = {
      otp: {
        ...base.otp,
        devFixedCode: undefined,
        resendCooldownSeconds: COOLDOWN_SECONDS,
      } satisfies AppConfig["otp"],
    } as unknown as AppConfigService;
    mail = new CapturingEmail();
    service = new ClockedAccountCodeService(prisma, config, mail);
  });

  const owner = () => ({ userId, address: email });
  const send = (purpose: AccountCodePurpose = PURPOSE) =>
    service.send({ id: userId, email, locale: "en" }, purpose);
  const codeOf = (purpose: AccountCodePurpose = PURPOSE) =>
    mail.lastAccountCodeFor(email, purpose);
  const wrongFor = (code: string) => (code === "000000" ? "111111" : "000000");
  const row = () =>
    prisma.accountCode.findUnique({
      where: { userId_purpose: { userId, purpose: PURPOSE } },
    });

  describe("send and the cooldown", () => {
    it("stores only a hash and emails the code; inside the cooldown it stores and sends nothing", async () => {
      await expect(send()).resolves.toEqual({ sent: true });
      const code = codeOf();
      const stored = await row();
      expect(stored!.codeHash).not.toContain(code);
      expect(stored!.attempts).toBe(0);
      expect(await service.cooldownLeft(userId, PURPOSE)).toBeGreaterThan(
        COOLDOWN_SECONDS - 2,
      );

      const again = await send();
      expect(again.sent).toBe(false);
      expect(again.sent === false && again.retryAfterSeconds).toBeGreaterThan(
        0,
      );
      expect(mail.accountCodesFor(email, PURPOSE)).toHaveLength(1);
      expect((await row())!.codeHash).toBe(stored!.codeHash);
    });

    it("sends exactly one code under parallel sends inside the cooldown", async () => {
      const results = await Promise.all(Array.from({ length: 8 }, send));
      expect(results.filter((r) => r.sent)).toHaveLength(1);
      expect(mail.accountCodesFor(email, PURPOSE)).toHaveLength(1);
    });

    it("past the cooldown replaces the code and restarts its attempts", async () => {
      await send();
      const first = codeOf();
      await expect(
        service.check(owner(), PURPOSE, wrongFor(first)),
      ).resolves.toEqual({ ok: false, reason: "INVALID" });
      expect((await row())!.attempts).toBe(1);

      service.at = Date.now() + (COOLDOWN_SECONDS + 1) * 1000;
      expect(await service.cooldownLeft(userId, PURPOSE)).toBe(0);
      await expect(send()).resolves.toEqual({ sent: true });
      const second = codeOf();
      expect((await row())!.attempts).toBe(0);
      if (first !== second) {
        await expect(service.check(owner(), PURPOSE, first)).resolves.toEqual({
          ok: false,
          reason: "INVALID",
        });
      }
      await expect(
        service.check(owner(), PURPOSE, second),
      ).resolves.toMatchObject({ ok: true });
    });

    it("deletes the code when the email is refused, so an immediate retry can send", async () => {
      mail.failNext();
      await expect(send()).rejects.toThrow();
      expect(await row()).toBeNull();
      await expect(send()).resolves.toEqual({ sent: true });
    });

    it("keeps one code per purpose: a reset code leaves the verification code alone", async () => {
      await send("EMAIL_VERIFICATION");
      await send("PASSWORD_RESET");
      const verification = codeOf("EMAIL_VERIFICATION");
      await expect(
        service.check(owner(), "EMAIL_VERIFICATION", verification),
      ).resolves.toMatchObject({ ok: true });
      expect(await prisma.accountCode.count({ where: { userId } })).toBe(2);
    });
  });

  describe("check and dropDead", () => {
    it("answers EXPIRED when no code was sent", async () => {
      await expect(service.check(owner(), PURPOSE, "123456")).resolves.toEqual({
        ok: false,
        reason: "EXPIRED",
      });
    });

    it("closes the code after MAX_CODE_ATTEMPTS wrong guesses: TOO_MANY_ATTEMPTS, then gone", async () => {
      await send();
      const code = codeOf();
      for (let i = 0; i < MAX_CODE_ATTEMPTS; i += 1) {
        await expect(
          service.check(owner(), PURPOSE, wrongFor(code)),
        ).resolves.toEqual({ ok: false, reason: "INVALID" });
      }
      await expect(service.check(owner(), PURPOSE, code)).resolves.toEqual({
        ok: false,
        reason: "TOO_MANY_ATTEMPTS",
      });
      expect(await row()).toBeNull();
      await expect(service.check(owner(), PURPOSE, code)).resolves.toEqual({
        ok: false,
        reason: "EXPIRED",
      });
    });

    it("answers EXPIRED for a correct code past its expiry, and deletes it", async () => {
      await send();
      const code = codeOf();
      service.at = Date.now() + 16 * 60_000;
      await expect(service.check(owner(), PURPOSE, code)).resolves.toEqual({
        ok: false,
        reason: "EXPIRED",
      });
      expect(await row()).toBeNull();
    });

    it("compares at most MAX_CODE_ATTEMPTS of 12 parallel wrong guesses", async () => {
      await send();
      const code = codeOf();
      const results = await Promise.all(
        Array.from({ length: 12 }, () =>
          service.check(owner(), PURPOSE, wrongFor(code)),
        ),
      );
      expect(results.every((r) => !r.ok)).toBe(true);
      // The compared wrong codes are the ones the budget kept.
      const kept = await prisma.authRateLimit.findUniqueOrThrow({
        where: { key: `${RATE_LIMIT_SCOPES.CODE_GUESS_HOUR}:${email}` },
      });
      expect(kept.count).toBe(MAX_CODE_ATTEMPTS);
      await expect(service.check(owner(), PURPOSE, code)).resolves.toEqual({
        ok: false,
        reason: "EXPIRED",
      });
    });
  });

  describe("release and consume", () => {
    it("release gives back a correct check's attempt, so the code still works at the cap", async () => {
      await send();
      const code = codeOf();
      for (let i = 0; i < MAX_CODE_ATTEMPTS - 1; i += 1) {
        await service.check(owner(), PURPOSE, wrongFor(code));
      }
      const checked = await service.check(owner(), PURPOSE, code);
      expect(checked.ok).toBe(true);
      expect((await row())!.attempts).toBe(MAX_CODE_ATTEMPTS);

      await service.release(
        userId,
        PURPOSE,
        checked.ok ? checked.codeHash : "",
      );
      expect((await row())!.attempts).toBe(MAX_CODE_ATTEMPTS - 1);
      await expect(
        service.check(owner(), PURPOSE, code),
      ).resolves.toMatchObject({ ok: true });
    });

    it("release is a no-op for another hash and once the code is used", async () => {
      await send();
      const code = codeOf();
      const checked = await service.check(owner(), PURPOSE, code);
      if (!checked.ok) throw new Error("expected a match");

      await service.release(userId, PURPOSE, "not-the-hash");
      expect((await row())!.attempts).toBe(1);
      expect(
        await service.consume(prisma, userId, PURPOSE, checked.codeHash),
      ).toBe(true);
      await service.release(userId, PURPOSE, checked.codeHash);
      expect(await row()).toBeNull();
    });

    it("a checked code is used exactly once under parallel uses", async () => {
      await send();
      const checked = await service.check(owner(), PURPOSE, codeOf());
      if (!checked.ok) throw new Error("expected a match");
      const used = await Promise.all(
        Array.from({ length: 8 }, () =>
          service.consume(prisma, userId, PURPOSE, checked.codeHash),
        ),
      );
      expect(used.filter(Boolean)).toHaveLength(1);
    });
  });

  describe("the address's wrong-code budget", () => {
    it("once spent, refuses even the right code unchecked, as a wrong one", async () => {
      await prisma.authRateLimit.create({
        data: {
          key: `${RATE_LIMIT_SCOPES.CODE_GUESS_HOUR}:${email}`,
          count: CODE_GUESS_FAILURES_PER_HOUR,
          windowStart: new Date(),
        },
      });
      await send();
      await expect(service.check(owner(), PURPOSE, codeOf())).resolves.toEqual({
        ok: false,
        reason: "INVALID",
      });
      expect((await row())!.attempts).toBe(0);
    });

    it("is keyed by the address however it was typed", async () => {
      await send();
      const code = codeOf();
      await service.check(
        { userId, address: `  ${email.toUpperCase()} ` },
        PURPOSE,
        wrongFor(code),
      );
      const kept = await prisma.authRateLimit.findUniqueOrThrow({
        where: { key: `${RATE_LIMIT_SCOPES.CODE_GUESS_HOUR}:${email}` },
      });
      expect(kept.count).toBe(1);
    });
  });
});
