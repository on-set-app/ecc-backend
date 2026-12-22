import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import type { LoginLocale } from "@shared";

import { AppConfigService } from "../../../config/config.service";
import {
  OtpExpiredError,
  OtpInvalidError,
  OtpResendCooldownError,
  OtpTooManyAttemptsError,
} from "../../../common/errors/domain-errors";
import { rateLimitIpKey } from "../../../common/net/rate-limit-ip-key";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { consumeAuthRateLimit } from "../auth-rate-limit";
import { takeCodeGuess } from "../code-guess-budget";
import { redactEmail } from "../email/redact-email";
import {
  EMAIL_PORT,
  type EmailPort,
  type LoginCodePurpose,
} from "../ports/email.port";

import { MAX_CODE_ATTEMPTS, RATE_LIMIT_SCOPES } from "./otp.constants";

// =============================================================================
// Login codes on Postgres (2026-11-02; were Redis keys + a Lua script).
// -----------------------------------------------------------------------------
// Every guarantee the Lua script gave is kept, each by ONE conditional
// statement that Postgres serialises on the row lock — never read-then-write
// in Node:
//
//   * attempt cap   — `UPDATE … SET attempts = attempts + 1 WHERE attempts < cap
//                     RETURNING`: a guess is compared only after it won one of
//                     the `cap` slots, so 30 parallel guesses evaluate 5.
//   * single use    — `DELETE … WHERE codeHash = … RETURNING`: of N parallel
//                     correct verifies exactly one deletes the row.
//   * expiry        — every statement filters on expiresAt.
//   * request limits — `INSERT … ON CONFLICT DO UPDATE … RETURNING count`
//                     per email and per IP; the resend cooldown is the
//                     WHERE of the code upsert itself.
//
// Verification is split into check() and consume() so the auth service can
// answer SIGNUP_REQUIRED (no finished account) or ACCOUNT_EXISTS (signup on a
// finished account) without burning the code; release() hands back the
// attempt such a correct check spent, and holdForSignup() keeps a
// SIGNUP_REQUIRED code alive long enough for the sign-up screens.
// Times are passed from Node as UTC (the columns are `timestamp(3)` in UTC).
// =============================================================================

export interface OtpRequestContext {
  readonly locale: LoginLocale;
  readonly ip?: string;
  /** Which copy the code email uses; sign-in when omitted. */
  readonly purpose?: LoginCodePurpose;
}

function utc(date: Date): Prisma.Sql {
  return Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    @Inject(EMAIL_PORT) private readonly email: EmailPort,
  ) {}

  async request(email: string, ctx: OtpRequestContext): Promise<void> {
    const now = this.now();
    // Read-only pre-check so a resend tap inside the cooldown does not spend
    // the hourly budget. The upsert below re-checks atomically.
    await this.assertOutsideCooldown(email, now);

    if (ctx.ip) {
      await consumeAuthRateLimit(
        this.prisma,
        `${RATE_LIMIT_SCOPES.IP}:${rateLimitIpKey(ctx.ip)}`,
        this.config.otp.maxPerIpPerHour,
        now,
      );
    }
    await consumeAuthRateLimit(
      this.prisma,
      `${RATE_LIMIT_SCOPES.EMAIL}:${email}`,
      this.config.otp.maxPerHour,
      now,
    );

    const devCode = this.config.otp.devFixedCode;
    const code = devCode ?? this.generateCode();
    const stored = await this.storeCode(email, this.hash(code), now);
    if (!stored) {
      throw await this.cooldownError(email, now);
    }

    if (devCode) {
      this.logger.warn(
        `DEV OTP bypass active — fixed code ${devCode} accepted for ${redactEmail(email)}`,
      );
      return;
    }

    try {
      await this.email.sendLoginCode({
        to: email,
        code,
        locale: ctx.locale,
        purpose: ctx.purpose ?? "SIGN_IN",
        // The normal TTL, also on a sign-up code: the longer hold only
        // starts once verify has answered SIGNUP_REQUIRED.
        expiresInMinutes: Math.max(
          1,
          Math.round(this.config.otp.ttlSeconds / 60),
        ),
      });
    } catch (err) {
      // Nothing arrived, so nothing should block an immediate retry.
      await this.prisma.emailOtp.deleteMany({
        where: { email, codeHash: this.hash(code) },
      });
      throw err;
    }
  }

  /** check() + consume(): the plain single-step verification. */
  async verify(email: string, code: string): Promise<void> {
    const codeHash = await this.check(email, code);
    await this.consume(email, codeHash);
  }

  /**
   * Spend one attempt and compare. Returns the stored hash on a match (for
   * consume()); throws OTP_INVALID / OTP_EXPIRED / OTP_TOO_MANY_ATTEMPTS.
   * The code stays live until consume() — check() alone never logs anyone in.
   * UX phase B1: a wrong guess also spends the address's wrong-code budget
   * (code-guess-budget.ts); once that is spent, every check answers
   * OTP_INVALID without looking at the code.
   */
  async check(email: string, code: string): Promise<string> {
    const now = this.now();
    const guess = await takeCodeGuess(this.prisma, email, now);
    if (!guess.allowed) throw new OtpInvalidError("Incorrect OTP code");
    const slots = await this.prisma.$queryRaw<Array<{ codeHash: string }>>`
      UPDATE "EmailOtp"
      SET "attempts" = "attempts" + 1
      WHERE "email" = ${email}
        AND "expiresAt" > ${utc(now)}
        AND "attempts" < ${MAX_CODE_ATTEMPTS}
      RETURNING "codeHash"`;

    const slot = slots[0];
    if (!slot) {
      await guess.giveBack();
      throw await this.noSlotError(email, now);
    }
    if (!sameHash(slot.codeHash, this.hash(code))) {
      throw new OtpInvalidError("Incorrect OTP code");
    }
    await guess.giveBack();
    return slot.codeHash;
  }

  /**
   * Give back the attempt a successful check() spent, for a verify that
   * answers without signing in (SIGNUP_REQUIRED, ACCOUNT_EXISTS) and expects
   * the immediate retry with the same code: someone who used the rest of the
   * budget on typos must not be locked out of it. Keyed on the stored hash,
   * which only a correct check() returns, and it returns only the one slot
   * that check took, so wrong guesses stay capped at MAX_CODE_ATTEMPTS. A
   * no-op once the code was consumed or replaced by a resend.
   */
  async release(email: string, codeHash: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "EmailOtp"
      SET "attempts" = "attempts" - 1
      WHERE "email" = ${email}
        AND "codeHash" = ${codeHash}
        AND "attempts" > 0`;
  }

  /**
   * Round 4 set 2 (§1.3): keep a code that verify just answered
   * SIGNUP_REQUIRED with (checked correct, no finished account) usable for the
   * account-type, consent and name screens before the final verify with the
   * same code. Its expiry becomes
   *   max(current expiry, min(now + signupHoldSeconds,
   *                           issued + signupHoldMaxSeconds))
   * — at least the hold from now, never past the cap from issue time, never
   * shorter than it was. Attempts are untouched: wrong guesses still count
   * toward MAX_CODE_ATTEMPTS. Keyed on the stored hash, which only a correct
   * check() returns; a no-op once the code expired, was consumed, or was
   * replaced by a resend (createdAt is reset on every issue).
   */
  async holdForSignup(email: string, codeHash: string): Promise<void> {
    const now = this.now();
    const { signupHoldSeconds, signupHoldMaxSeconds } = this.config.otp;
    const holdUntil = new Date(now.getTime() + signupHoldSeconds * 1000);
    await this.prisma.$executeRaw`
      UPDATE "EmailOtp"
      SET "expiresAt" = GREATEST(
            "expiresAt",
            LEAST(
              ${utc(holdUntil)},
              "createdAt" + (${signupHoldMaxSeconds}::int * INTERVAL '1 second')
            )
          )
      WHERE "email" = ${email}
        AND "codeHash" = ${codeHash}
        AND "expiresAt" > ${utc(now)}`;
  }

  /** Delete the checked code; exactly one of any parallel callers succeeds. */
  async consume(email: string, codeHash: string): Promise<void> {
    const deleted = await this.prisma.$executeRaw`
      DELETE FROM "EmailOtp"
      WHERE "email" = ${email} AND "codeHash" = ${codeHash}`;
    if (deleted === 0) {
      throw new OtpExpiredError("OTP expired or already used");
    }
  }

  /** Seam for tests that need to move time. */
  protected now(): Date {
    return new Date();
  }

  private async noSlotError(email: string, now: Date): Promise<Error> {
    const row = await this.prisma.emailOtp.findUnique({ where: { email } });
    if (!row || row.expiresAt.getTime() <= now.getTime()) {
      if (row) await this.prisma.emailOtp.deleteMany({ where: { email } });
      return new OtpExpiredError("OTP expired or not requested");
    }
    // Attempts exhausted: drop the code, like the Lua script did.
    await this.prisma.emailOtp.deleteMany({ where: { email } });
    return new OtpTooManyAttemptsError("Too many OTP attempts for this code");
  }

  private async storeCode(
    email: string,
    codeHash: string,
    now: Date,
  ): Promise<boolean> {
    const expiresAt = new Date(
      now.getTime() + this.config.otp.ttlSeconds * 1000,
    );
    const cooldownCutoff = new Date(
      now.getTime() - this.config.otp.resendCooldownSeconds * 1000,
    );
    const rows = await this.prisma.$queryRaw<Array<{ email: string }>>`
      INSERT INTO "EmailOtp" ("email", "codeHash", "attempts", "expiresAt", "lastSentAt", "createdAt")
      VALUES (${email}, ${codeHash}, 0, ${utc(expiresAt)}, ${utc(now)}, ${utc(now)})
      ON CONFLICT ("email") DO UPDATE
      SET "codeHash" = EXCLUDED."codeHash",
          "attempts" = 0,
          "expiresAt" = EXCLUDED."expiresAt",
          "lastSentAt" = EXCLUDED."lastSentAt",
          "createdAt" = EXCLUDED."createdAt"
      WHERE "EmailOtp"."lastSentAt" <= ${utc(cooldownCutoff)}
      RETURNING "email"`;
    return rows.length > 0;
  }

  private async assertOutsideCooldown(email: string, now: Date): Promise<void> {
    const row = await this.prisma.emailOtp.findUnique({
      where: { email },
      select: { lastSentAt: true },
    });
    if (row && this.cooldownLeft(row.lastSentAt, now) > 0) {
      throw await this.cooldownError(email, now);
    }
  }

  private async cooldownError(email: string, now: Date): Promise<Error> {
    const row = await this.prisma.emailOtp.findUnique({
      where: { email },
      select: { lastSentAt: true },
    });
    const retryAfterSeconds = row
      ? Math.max(1, this.cooldownLeft(row.lastSentAt, now))
      : 1;
    return new OtpResendCooldownError(
      "Code sent recently",
      `A code was just sent. Try again in ${retryAfterSeconds} seconds.`,
      { retryAfterSeconds },
    );
  }

  private cooldownLeft(lastSentAt: Date, now: Date): number {
    const readyAt =
      lastSentAt.getTime() + this.config.otp.resendCooldownSeconds * 1000;
    return Math.ceil((readyAt - now.getTime()) / 1000);
  }

  private generateCode(): string {
    return randomInt(0, 1_000_000).toString().padStart(6, "0");
  }

  private hash(code: string): string {
    return createHmac("sha256", this.config.otp.hmacSecret)
      .update(code)
      .digest("hex");
  }
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}
