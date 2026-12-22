import {
  OtpExpiredError,
  OtpInvalidError,
  OtpResendCooldownError,
  OtpTooManyAttemptsError,
} from "../../src/common/errors/domain-errors";
import { AppConfigService } from "../../src/config/config.service";
import type { AppConfig } from "../../src/config/env.schema";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RATE_LIMIT_SCOPES } from "../../src/modules/auth/otp/otp.constants";
import { OtpService } from "../../src/modules/auth/otp/otp.service";
import {
  createTestApp,
  CapturingEmail,
  type TestApp,
} from "../helpers/test-app";

// =============================================================================
// Login codes on Postgres (2026-11-02).
// -----------------------------------------------------------------------------
// Ported from the Redis/Lua suite. The guarantees under test — an atomic
// attempt cap, a single-use code, expiry, and request limits per email and
// per IP — only hold if the database enforces them, so these run against a
// real Postgres with parallel requests (Promise.all), never a fake.
// =============================================================================

const MAX_ATTEMPTS = 5;
const MINUTE = 60_000;

/**
 * OtpService on a clock the test sets (the service's `now()` seam): the real
 * time until `at` is set, then exactly `at`.
 */
class ClockedOtpService extends OtpService {
  at: number | null = null;

  protected override now(): Date {
    return this.at === null ? new Date() : new Date(this.at);
  }
}

describe("integration — OtpService on Postgres", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let seq = 0;
  let email: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.emailOtp.deleteMany({
      where: { email: { startsWith: "otp-spec-" } },
    });
    await prisma.authRateLimit.deleteMany({
      where: { key: { contains: "otp-spec-" } },
    });
    // Every IP this suite uses is 10.x; its buckets are keyed by IP alone.
    await prisma.authRateLimit.deleteMany({
      where: { key: { startsWith: `${RATE_LIMIT_SCOPES.IP}:10.` } },
    });
    await ctx.close();
  });

  beforeEach(() => {
    seq += 1;
    email = `otp-spec-${process.pid}-${seq}@example.test`;
  });

  function makeService(overrides: Partial<AppConfig["otp"]> = {}): {
    service: ClockedOtpService;
    mail: CapturingEmail;
  } {
    const base = ctx.app.get(AppConfigService);
    // OtpService reads only `otp`; the rest of the config is irrelevant here.
    const config = {
      otp: {
        ...base.otp,
        devFixedCode: undefined,
        maxPerHour: 50,
        maxPerIpPerHour: 1000,
        resendCooldownSeconds: 0,
        ...overrides,
      },
    } as unknown as AppConfigService;
    const mail = new CapturingEmail();
    return { service: new ClockedOtpService(prisma, config, mail), mail };
  }

  /**
   * UX phase B1: the wrong guesses the address's budget kept
   * (code-guess-budget.ts). Only a compared wrong code keeps its slot, so
   * this is how many wrong codes were really compared.
   */
  async function wrongGuessesCounted(): Promise<number> {
    const row = await prisma.authRateLimit.findUnique({
      where: { key: `${RATE_LIMIT_SCOPES.CODE_GUESS_HOUR}:${email}` },
    });
    return row?.count ?? 0;
  }

  async function requestCode(service: OtpService, mail: CapturingEmail) {
    await service.request(email, { locale: "ar", ip: "10.0.0.1" });
    const correct = mail.lastCodeFor(email);
    const wrong = correct === "000000" ? "000001" : "000000";
    return { correct, wrong };
  }

  it("stores only a hash, sends the code by email in the given locale, and sets the TTL", async () => {
    const { service, mail } = makeService();

    await service.request(email, { locale: "en", ip: "10.0.0.1" });

    const sent = mail.lastFor(email);
    expect(sent.code).toMatch(/^\d{6}$/);
    expect(sent.locale).toBe("en");
    expect(sent.expiresInMinutes).toBe(5);
    const row = await prisma.emailOtp.findUniqueOrThrow({ where: { email } });
    expect(row.codeHash).not.toContain(sent.code);
    expect(row.attempts).toBe(0);
    const ttlMs = row.expiresAt.getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(290_000);
    expect(ttlMs).toBeLessThanOrEqual(300_000);
  });

  it("verifies the correct code once and deletes it", async () => {
    const { service, mail } = makeService();
    const { correct } = await requestCode(service, mail);

    await service.verify(email, correct);

    expect(await prisma.emailOtp.findUnique({ where: { email } })).toBeNull();
    await expect(service.verify(email, correct)).rejects.toBeInstanceOf(
      OtpExpiredError,
    );
  });

  it("throws OtpExpiredError when no code was requested", async () => {
    const { service } = makeService();
    await expect(service.verify(email, "123456")).rejects.toBeInstanceOf(
      OtpExpiredError,
    );
  });

  it("refuses an expired code even when it is correct", async () => {
    const { service, mail } = makeService();
    const { correct } = await requestCode(service, mail);
    await prisma.emailOtp.update({
      where: { email },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    await expect(service.verify(email, correct)).rejects.toBeInstanceOf(
      OtpExpiredError,
    );
  });

  it("counts a wrong code and keeps the expiry", async () => {
    const { service, mail } = makeService();
    const { wrong } = await requestCode(service, mail);
    const before = await prisma.emailOtp.findUniqueOrThrow({
      where: { email },
    });

    await expect(service.verify(email, wrong)).rejects.toBeInstanceOf(
      OtpInvalidError,
    );

    const after = await prisma.emailOtp.findUniqueOrThrow({ where: { email } });
    expect(after.attempts).toBe(1);
    expect(after.expiresAt).toEqual(before.expiresAt);
  });

  it("locks the code after MAX_ATTEMPTS wrong guesses, even for the right one", async () => {
    const { service, mail } = makeService();
    const { correct, wrong } = await requestCode(service, mail);

    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await expect(service.verify(email, wrong)).rejects.toBeInstanceOf(
        OtpInvalidError,
      );
    }
    await expect(service.verify(email, correct)).rejects.toBeInstanceOf(
      OtpTooManyAttemptsError,
    );
  });

  it("evaluates at most MAX_ATTEMPTS of 30 parallel wrong guesses", async () => {
    const { service, mail } = makeService();
    const { correct, wrong } = await requestCode(service, mail);

    const results = await Promise.allSettled(
      Array.from({ length: 30 }, () => service.verify(email, wrong)),
    );

    // UX phase B1: past the address's wrong-code budget a guess answers
    // OTP_INVALID without being compared, so the answers alone no longer
    // count the comparisons; the budget does (a compared wrong code is the
    // only check that keeps its slot).
    const invalid = results.filter(
      (r) => r.status === "rejected" && r.reason instanceof OtpInvalidError,
    );
    expect(invalid.length).toBeGreaterThanOrEqual(MAX_ATTEMPTS);
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    expect(await wrongGuessesCounted()).toBe(MAX_ATTEMPTS);
    await expect(service.verify(email, correct)).rejects.toBeInstanceOf(
      OtpExpiredError,
    );
  });

  it("never lets a correct code through once 30 parallel guesses used the budget", async () => {
    const { service, mail } = makeService();
    const { correct, wrong } = await requestCode(service, mail);

    // The right code hidden among wrong ones: it may win only if it is one
    // of the first MAX_ATTEMPTS evaluated, and then exactly once.
    const guesses = Array.from({ length: 30 }, (_, i) =>
      i === 29 ? correct : wrong,
    );
    const results = await Promise.allSettled(
      guesses.map((g) => service.verify(email, g)),
    );

    // UX phase B1: the compared wrong codes are the ones the address's
    // budget kept (wrongGuessesCounted); the rest were refused unchecked.
    const won = results.filter((r) => r.status === "fulfilled").length;
    expect(won).toBeLessThanOrEqual(1);
    expect(won + (await wrongGuessesCounted())).toBeLessThanOrEqual(
      MAX_ATTEMPTS,
    );
  });

  it("accepts a correct code exactly once under 10 parallel verifies", async () => {
    const { service, mail } = makeService();
    const { correct } = await requestCode(service, mail);

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => service.verify(email, correct)),
    );

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      results.every(
        (r) =>
          r.status === "fulfilled" ||
          r.reason instanceof OtpExpiredError ||
          r.reason instanceof OtpTooManyAttemptsError,
      ),
    ).toBe(true);
  });

  it("a checked-but-unconsumed code can be consumed exactly once", async () => {
    const { service, mail } = makeService();
    const { correct } = await requestCode(service, mail);

    const hash = await service.check(email, correct);
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => service.consume(email, hash)),
    );

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  // Round 4 (A1): a verify that answers without signing in (SIGNUP_REQUIRED,
  // ACCOUNT_EXISTS) gives back the attempt its correct check spent, so the
  // immediate retry with the same code works even at the cap.
  it("release() gives back a correct check's attempt, so the same code still works at the cap", async () => {
    const { service, mail } = makeService();
    const { correct, wrong } = await requestCode(service, mail);
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) {
      await expect(service.verify(email, wrong)).rejects.toBeInstanceOf(
        OtpInvalidError,
      );
    }

    const hash = await service.check(email, correct);
    await service.release(email, hash);

    const row = await prisma.emailOtp.findUniqueOrThrow({ where: { email } });
    expect(row.attempts).toBe(MAX_ATTEMPTS - 1);
    await service.verify(email, correct);
  });

  it("release() never lets wrong guesses past the cap", async () => {
    const { service, mail } = makeService();
    const { correct, wrong } = await requestCode(service, mail);

    // Correct checks that answer without signing in, between the guesses.
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await service.release(email, await service.check(email, correct));
      await expect(service.verify(email, wrong)).rejects.toBeInstanceOf(
        OtpInvalidError,
      );
    }
    // A wrong guess cannot release anything: release() keys on the hash.
    await service.release(email, "0".repeat(64));

    await expect(service.verify(email, correct)).rejects.toBeInstanceOf(
      OtpTooManyAttemptsError,
    );
  });

  it("release() is a no-op once the code was consumed or replaced", async () => {
    const { service, mail } = makeService();
    const first = await requestCode(service, mail);
    const firstHash = await service.check(email, first.correct);

    await requestCode(service, mail);
    await service.release(email, firstHash);
    const row = await prisma.emailOtp.findUniqueOrThrow({ where: { email } });
    expect(row.attempts).toBe(0);

    const second = mail.lastCodeFor(email);
    const secondHash = await service.check(email, second);
    await service.consume(email, secondHash);
    await service.release(email, secondHash);
    expect(await prisma.emailOtp.count({ where: { email } })).toBe(0);
  });

  it("enforces the hourly limit per email", async () => {
    const { service } = makeService({ maxPerHour: 2 });

    await service.request(email, { locale: "ar", ip: "10.0.0.2" });
    await service.request(email, { locale: "ar", ip: "10.0.0.3" });
    await expect(
      service.request(email, { locale: "ar", ip: "10.0.0.4" }),
    ).rejects.toBeInstanceOf(OtpTooManyAttemptsError);
  });

  it("enforces the per-email limit atomically under 20 parallel requests", async () => {
    const { service, mail } = makeService({ maxPerHour: 3 });

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        service.request(email, { locale: "ar", ip: `10.1.0.${i}` }),
      ),
    );

    // What is atomic is the per-email budget: exactly 3 requests get past it
    // and the other 17 are refused by it, never more. Of those 3, a request
    // that took its `now` before a sibling stored its code can still be
    // refused by the resend-cooldown upsert (lastSentAt <= now - cooldown is
    // false for an out-of-order write, even at cooldown 0) — correct in
    // production, where the cooldown is > 0, but under full-suite load it
    // made an exact "3 fulfilled" flaky. So: the limit holds exactly, every
    // passer either sent or hit the cooldown, and one mail per send.
    const overLimit = results.filter(
      (r) =>
        r.status === "rejected" &&
        (r as PromiseRejectedResult).reason instanceof OtpTooManyAttemptsError,
    );
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const cooldown = results.filter(
      (r) =>
        r.status === "rejected" &&
        (r as PromiseRejectedResult).reason instanceof OtpResendCooldownError,
    );
    expect(overLimit).toHaveLength(17);
    expect(fulfilled.length + cooldown.length).toBe(3);
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(mail.countFor(email)).toBe(fulfilled.length);
  });

  it("enforces the hourly limit per IP across addresses, atomically", async () => {
    const { service } = makeService({ maxPerIpPerHour: 4 });
    const ip = `10.2.${process.pid % 250}.${seq % 250}`;
    // An earlier run against the same database within the hour, whose pid
    // had the same remainder, left this bucket full; start it empty.
    await prisma.authRateLimit.deleteMany({
      where: { key: `${RATE_LIMIT_SCOPES.IP}:${ip}` },
    });

    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) =>
        service.request(`otp-spec-ip-${seq}-${i}@example.test`, {
          locale: "ar",
          ip,
        }),
      ),
    );

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(4);
    expect(
      results
        .filter((r) => r.status === "rejected")
        .every(
          (r) =>
            (r as PromiseRejectedResult).reason instanceof
            OtpTooManyAttemptsError,
        ),
    ).toBe(true);
  });

  it("refuses a resend inside the cooldown and says when to retry", async () => {
    const { service, mail } = makeService({ resendCooldownSeconds: 30 });

    await service.request(email, { locale: "ar", ip: "10.0.0.5" });
    const err = await service
      .request(email, { locale: "ar", ip: "10.0.0.5" })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(OtpResendCooldownError);
    expect(
      (err as OtpResendCooldownError).params.retryAfterSeconds,
    ).toBeGreaterThan(0);
    expect(mail.countFor(email)).toBe(1);
  });

  it("sends exactly one code under parallel resends inside the cooldown", async () => {
    const { service, mail } = makeService({ resendCooldownSeconds: 30 });

    await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        service.request(email, { locale: "ar", ip: "10.0.0.6" }),
      ),
    );

    expect(mail.countFor(email)).toBe(1);
  });

  it("a resend after the cooldown replaces the code and resets attempts", async () => {
    const { service, mail } = makeService({ resendCooldownSeconds: 30 });
    const { correct: first, wrong } = await requestCode(service, mail);
    await expect(service.verify(email, wrong)).rejects.toBeInstanceOf(
      OtpInvalidError,
    );
    await prisma.emailOtp.update({
      where: { email },
      data: { lastSentAt: new Date(Date.now() - 31_000) },
    });

    await service.request(email, { locale: "ar", ip: "10.0.0.7" });
    const second = mail.lastCodeFor(email);

    const row = await prisma.emailOtp.findUniqueOrThrow({ where: { email } });
    expect(row.attempts).toBe(0);
    if (second !== first) {
      await expect(service.verify(email, first)).rejects.toBeInstanceOf(
        OtpInvalidError,
      );
    }
    await service.verify(email, second);
  });

  it("lets the user ask again at once when the email could not be sent", async () => {
    const { service, mail } = makeService({ resendCooldownSeconds: 30 });
    mail.failNext();

    await expect(
      service.request(email, { locale: "ar", ip: "10.0.0.8" }),
    ).rejects.toThrow();
    expect(await prisma.emailOtp.findUnique({ where: { email } })).toBeNull();

    await service.request(email, { locale: "ar", ip: "10.0.0.8" });
    expect(mail.countFor(email)).toBe(1);
  });

  it("stores the dev fixed code and sends nothing when OTP_DEV_FIXED_CODE is set", async () => {
    const { service, mail } = makeService({ devFixedCode: "000000" });

    await service.request(email, { locale: "ar", ip: "10.0.0.9" });

    expect(mail.countFor(email)).toBe(0);
    await service.verify(email, "000000");
  });

  // ===========================================================================
  // Round 4 set 2 (§1.3): holdForSignup() keeps a code verify answered
  // SIGNUP_REQUIRED with usable for the sign-up screens: expiry becomes
  // max(current, min(now + 15 min, issued + 30 min)). Attempts untouched.
  // ===========================================================================
  describe("holdForSignup()", () => {
    async function row() {
      return prisma.emailOtp.findUniqueOrThrow({ where: { email } });
    }

    it("keeps a correct code usable 15 minutes from now, past the 5-minute TTL", async () => {
      const { service, mail } = makeService();
      const t0 = Date.now();
      service.at = t0;
      const { correct } = await requestCode(service, mail);
      const issued = (await row()).createdAt.getTime();

      service.at = t0 + 1 * MINUTE;
      const hash = await service.check(email, correct);
      await service.release(email, hash);
      await service.holdForSignup(email, hash);

      const held = await row();
      expect(held.expiresAt.getTime()).toBe(issued + 16 * MINUTE);
      expect(held.attempts).toBe(0);

      service.at = t0 + 10 * MINUTE;
      await service.verify(email, correct);
    });

    it("expires once the hold is over", async () => {
      const { service, mail } = makeService();
      const t0 = Date.now();
      service.at = t0;
      const { correct } = await requestCode(service, mail);

      service.at = t0 + 1 * MINUTE;
      await service.holdForSignup(email, await service.check(email, correct));

      service.at = t0 + 16 * MINUTE + 1_000;
      await expect(service.verify(email, correct)).rejects.toBeInstanceOf(
        OtpExpiredError,
      );
    });

    it("never holds a code past 30 minutes from issue, however often it is renewed", async () => {
      const { service, mail } = makeService();
      const t0 = Date.now();
      service.at = t0;
      const { correct } = await requestCode(service, mail);
      const issued = (await row()).createdAt.getTime();

      for (const minute of [1, 14, 20, 29]) {
        service.at = t0 + minute * MINUTE;
        const hash = await service.check(email, correct);
        await service.release(email, hash);
        await service.holdForSignup(email, hash);
      }
      expect((await row()).expiresAt.getTime()).toBe(issued + 30 * MINUTE);

      service.at = t0 + 30 * MINUTE + 1_000;
      await expect(service.verify(email, correct)).rejects.toBeInstanceOf(
        OtpExpiredError,
      );
    });

    it("never shortens a code that already lives longer", async () => {
      const { service, mail } = makeService({ ttlSeconds: 3600 });
      const t0 = Date.now();
      service.at = t0;
      const { correct } = await requestCode(service, mail);
      const before = (await row()).expiresAt.getTime();

      await service.holdForSignup(email, await service.check(email, correct));

      expect((await row()).expiresAt.getTime()).toBe(before);
    });

    it("leaves the attempt count alone: wrong guesses still lock the code during the hold", async () => {
      const { service, mail } = makeService();
      const t0 = Date.now();
      service.at = t0;
      const { correct, wrong } = await requestCode(service, mail);
      service.at = t0 + 1 * MINUTE;
      const hash = await service.check(email, correct);
      await service.release(email, hash);
      await service.holdForSignup(email, hash);
      expect((await row()).attempts).toBe(0);

      service.at = t0 + 10 * MINUTE;
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        await expect(service.verify(email, wrong)).rejects.toBeInstanceOf(
          OtpInvalidError,
        );
      }
      await expect(service.verify(email, correct)).rejects.toBeInstanceOf(
        OtpTooManyAttemptsError,
      );
    });

    it("is a no-op for a hash that is not the stored one, an expired code, or a replaced one", async () => {
      const { service, mail } = makeService();
      const t0 = Date.now();
      service.at = t0;
      const first = await requestCode(service, mail);
      const firstHash = await service.check(email, first.correct);
      const before = (await row()).expiresAt.getTime();

      // A guess cannot hold anything: it never learns the stored hash.
      await service.holdForSignup(email, "0".repeat(64));
      expect((await row()).expiresAt.getTime()).toBe(before);

      // An expired code is not brought back.
      service.at = t0 + 5 * MINUTE + 1_000;
      await service.holdForSignup(email, firstHash);
      expect((await row()).expiresAt.getTime()).toBe(before);

      // A resend replaced the code: the old hash holds nothing.
      service.at = t0;
      await requestCode(service, mail);
      const replaced = (await row()).expiresAt.getTime();
      await service.holdForSignup(email, firstHash);
      expect((await row()).expiresAt.getTime()).toBe(replaced);
    });
  });
});
