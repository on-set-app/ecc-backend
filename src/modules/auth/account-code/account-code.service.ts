import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";
import type { AccountCodePurpose, Prisma } from "@prisma/client";

import type { LoginLocale } from "@shared";

import { AppConfigService } from "../../../config/config.service";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { utc } from "../auth-rate-limit";
import { takeCodeGuess } from "../code-guess-budget";
import { redactEmail } from "../email/redact-email";
import { MAX_CODE_ATTEMPTS } from "../otp/otp.constants";
import { EMAIL_PORT, type EmailPort } from "../ports/email.port";

import { ACCOUNT_CODE_TTL_MINUTES } from "./account-code.constants";

// =============================================================================
// UX phase B1 — 6-digit codes emailed to an existing account.
// -----------------------------------------------------------------------------
// The password reset ("forgot password") and the proof of the address of a
// password sign-up. The login code's guarantees (otp.service.ts), each by ONE
// conditional statement Postgres serialises on the row lock:
//
//   * one live code — the row is keyed (userId, purpose); a send replaces it
//                     and resets its attempts;
//   * resend cooldown — the WHERE of that upsert: OTP_RESEND_COOLDOWN_SECONDS
//                     since the last send, or nothing is stored or sent;
//   * attempt cap   — `UPDATE … attempts + 1 WHERE attempts < cap RETURNING`:
//                     a guess is compared only after it won a slot;
//   * single use    — `DELETE … WHERE codeHash = … `: of parallel uses of one
//                     code exactly one deletes the row;
//   * expiry        — ACCOUNT_CODE_TTL_MINUTES, on every statement.
//   * wrong-code budget — per address across sends and purposes, shared with
//                     the login code (code-guess-budget.ts).
//
// Only HMAC-SHA256(OTP_HMAC_SECRET, purpose:userId:code) is stored, so a hash
// is worthless for another account or purpose. check() and consume() are
// split so a caller can stop between them (a weak password, a deleted
// account) and consume inside its own transaction. The callers decide what
// a failure is called and what the cooldown answers. Expired rows are
// deleted by the hourly auth sweep.
// =============================================================================

export interface AccountCodeRecipient {
  readonly id: string;
  readonly email: string;
  /** Language of the email. */
  readonly locale: LoginLocale;
}

export type AccountCodeSend =
  | { readonly sent: true }
  | { readonly sent: false; readonly retryAfterSeconds: number };

export type AccountCodeCheck =
  | { readonly ok: true; readonly codeHash: string }
  | {
      readonly ok: false;
      /**
       * INVALID: a wrong guess (an attempt spent), or the address's
       * wrong-code budget is spent. The other two mean ask for a new code.
       */
      readonly reason: "INVALID" | "EXPIRED" | "TOO_MANY_ATTEMPTS";
    };

@Injectable()
export class AccountCodeService {
  private readonly logger = new Logger(AccountCodeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    @Inject(EMAIL_PORT) private readonly email: EmailPort,
  ) {}

  /**
   * Seconds left before a new code may be sent; 0 when it may. Read-only, so
   * a tap inside the cooldown spends no hourly budget (send() re-checks).
   */
  async cooldownLeft(
    userId: string,
    purpose: AccountCodePurpose,
  ): Promise<number> {
    const row = await this.prisma.accountCode.findUnique({
      where: { userId_purpose: { userId, purpose } },
      select: { lastSentAt: true },
    });
    if (!row) return 0;
    const readyAt =
      row.lastSentAt.getTime() + this.config.otp.resendCooldownSeconds * 1000;
    return Math.max(0, Math.ceil((readyAt - this.now().getTime()) / 1000));
  }

  /**
   * Store a fresh code (replacing the account's live one) and email it.
   * Inside the cooldown nothing is stored or sent and the answer says how
   * long to wait. A refused delivery deletes the code and throws, so nothing
   * blocks an immediate retry.
   */
  async send(
    recipient: AccountCodeRecipient,
    purpose: AccountCodePurpose,
  ): Promise<AccountCodeSend> {
    const now = this.now();
    const devCode = this.config.otp.devFixedCode;
    const code = devCode ?? randomInt(0, 1_000_000).toString().padStart(6, "0");
    const codeHash = this.hash(recipient.id, purpose, code);
    if (!(await this.store(recipient.id, purpose, codeHash, now))) {
      const left = await this.cooldownLeft(recipient.id, purpose);
      return { sent: false, retryAfterSeconds: Math.max(1, left) };
    }

    if (devCode) {
      this.logger.warn(
        `DEV OTP bypass active — the fixed code is the ${purpose} code for ${redactEmail(recipient.email)}`,
      );
      return { sent: true };
    }

    try {
      await this.email.sendAccountCode({
        to: recipient.email,
        code,
        purpose,
        locale: recipient.locale,
        expiresInMinutes: ACCOUNT_CODE_TTL_MINUTES,
      });
    } catch (err) {
      await this.prisma.accountCode.deleteMany({
        where: { userId: recipient.id, purpose, codeHash },
      });
      throw err;
    }
    return { sent: true };
  }

  /**
   * Spend one attempt and compare. On a match the code stays live until
   * consume(). A code that is past its expiry or out of attempts is deleted.
   * `address` keys the wrong-code budget: the address the code went to, or
   * the one typed when there is no account (`userId` "" then matches
   * nothing). With the budget spent the answer is INVALID, unchecked.
   */
  async check(
    owner: { readonly userId: string; readonly address: string },
    purpose: AccountCodePurpose,
    code: string,
  ): Promise<AccountCodeCheck> {
    const now = this.now();
    const { userId } = owner;
    const guess = await takeCodeGuess(this.prisma, owner.address, now);
    if (!guess.allowed) return { ok: false, reason: "INVALID" };
    const slots = await this.prisma.$queryRaw<Array<{ codeHash: string }>>`
      UPDATE "AccountCode"
      SET "attempts" = "attempts" + 1
      WHERE "userId" = ${userId}
        AND "purpose" = ${purpose}::"AccountCodePurpose"
        AND "expiresAt" > ${utc(now)}
        AND "attempts" < ${MAX_CODE_ATTEMPTS}
      RETURNING "codeHash"`;
    const slot = slots[0];
    if (!slot) {
      await guess.giveBack();
      return { ok: false, reason: await this.dropDead(userId, purpose, now) };
    }
    if (!sameHash(slot.codeHash, this.hash(userId, purpose, code))) {
      return { ok: false, reason: "INVALID" };
    }
    await guess.giveBack();
    return { ok: true, codeHash: slot.codeHash };
  }

  /**
   * Give back the attempt a correct check() spent when the caller could not
   * go on for a reason that is not the code's (AUTH_BUSY). Keyed on the
   * stored hash, which only a correct check() returns; a no-op once the
   * code was used or replaced.
   */
  async release(
    userId: string,
    purpose: AccountCodePurpose,
    codeHash: string,
  ): Promise<void> {
    await this.prisma.accountCode.updateMany({
      where: { userId, purpose, codeHash, attempts: { gt: 0 } },
      data: { attempts: { decrement: 1 } },
    });
  }

  /**
   * Use the checked code up, in the caller's transaction. False when it was
   * used, replaced or deleted meanwhile (a parallel use won).
   */
  async consume(
    db: Prisma.TransactionClient,
    userId: string,
    purpose: AccountCodePurpose,
    codeHash: string,
  ): Promise<boolean> {
    const { count } = await db.accountCode.deleteMany({
      where: { userId, purpose, codeHash },
    });
    return count > 0;
  }

  /** Seam for tests that need to move time. */
  protected now(): Date {
    return new Date();
  }

  /** Delete a code that can no longer be used, and say why it could not. */
  private async dropDead(
    userId: string,
    purpose: AccountCodePurpose,
    now: Date,
  ): Promise<"EXPIRED" | "TOO_MANY_ATTEMPTS"> {
    // Only a dead row: a code sent a moment ago by a parallel resend stays.
    const rows = await this.prisma.$queryRaw<Array<{ expired: boolean }>>`
      DELETE FROM "AccountCode"
      WHERE "userId" = ${userId}
        AND "purpose" = ${purpose}::"AccountCodePurpose"
        AND ("expiresAt" <= ${utc(now)} OR "attempts" >= ${MAX_CODE_ATTEMPTS})
      RETURNING ("expiresAt" <= ${utc(now)}) AS "expired"`;
    const row = rows[0];
    return row && !row.expired ? "TOO_MANY_ATTEMPTS" : "EXPIRED";
  }

  private async store(
    userId: string,
    purpose: AccountCodePurpose,
    codeHash: string,
    now: Date,
  ): Promise<boolean> {
    const expiresAt = new Date(
      now.getTime() + ACCOUNT_CODE_TTL_MINUTES * 60_000,
    );
    const cooldownCutoff = new Date(
      now.getTime() - this.config.otp.resendCooldownSeconds * 1000,
    );
    const rows = await this.prisma.$queryRaw<Array<{ userId: string }>>`
      INSERT INTO "AccountCode" ("userId", "purpose", "codeHash", "attempts", "expiresAt", "lastSentAt", "createdAt")
      VALUES (${userId}, ${purpose}::"AccountCodePurpose", ${codeHash}, 0, ${utc(expiresAt)}, ${utc(now)}, ${utc(now)})
      ON CONFLICT ("userId", "purpose") DO UPDATE
      SET "codeHash" = EXCLUDED."codeHash",
          "attempts" = 0,
          "expiresAt" = EXCLUDED."expiresAt",
          "lastSentAt" = EXCLUDED."lastSentAt",
          "createdAt" = EXCLUDED."createdAt"
      WHERE "AccountCode"."lastSentAt" <= ${utc(cooldownCutoff)}
      RETURNING "userId"`;
    return rows.length > 0;
  }

  private hash(
    userId: string,
    purpose: AccountCodePurpose,
    code: string,
  ): string {
    return createHmac("sha256", this.config.otp.hmacSecret)
      .update(`${purpose}:${userId}:${code}`)
      .digest("hex");
  }
}

/**
 * The hourly auth sweep (AuthRateLimitSweepCron): deletes codes past their
 * expiry. Every reader already treats them as gone. Returns how many went.
 */
export async function deleteExpiredAccountCodes(
  prisma: Pick<PrismaService, "accountCode">,
  now: Date,
): Promise<number> {
  const { count } = await prisma.accountCode.deleteMany({
    where: { expiresAt: { lte: now } },
  });
  return count;
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}
