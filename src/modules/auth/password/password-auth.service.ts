import { setTimeout as sleep } from "node:timers/promises";

import { Injectable, Logger } from "@nestjs/common";
import type { Prisma, User } from "@prisma/client";

import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  passwordProblem,
  type PasswordForgotInput,
  type PasswordLoginInput,
  type PasswordResetInput,
  type PasswordResetWithCodeInput,
  type PasswordResetWithLinkInput,
  type PasswordSignupInput,
  type TokenPair,
} from "@shared";

import {
  AccountLockedError,
  EmailInUseError,
  InvalidCredentialsError,
  ResetCodeInvalidError,
  ResetTokenExpiredError,
  ResetTokenInvalidError,
  WeakPasswordError,
} from "../../../common/errors/domain-errors";
import { isUniqueViolation } from "../../../common/errors/prisma-errors";
import { rateLimitIpKey } from "../../../common/net/rate-limit-ip-key";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { isRestorable } from "../../users/account-hold";
import { AccountCodeService } from "../account-code/account-code.service";
import { consumeAuthRateLimit, refundAuthRateLimit } from "../auth-rate-limit";
import {
  AuthService,
  proveAddressInTx,
  toLoginLocale,
  type AuthContext,
} from "../auth.service";
import { redactEmail } from "../email/redact-email";
import { RATE_LIMIT_SCOPES } from "../otp/otp.constants";
import { isSocialOnly } from "../sign-in-methods";
import {
  SessionVersionChangedError,
  TokenService,
} from "../tokens/token.service";

import { PasswordHasher } from "./password-hasher";
import {
  FORGOT_ANSWER_AFTER_MS,
  FORGOT_PER_EMAIL_PER_HOUR,
  FORGOT_PER_IP_PER_HOUR,
  LOGIN_FAILURES_PER_EMAIL_PER_HOUR,
  LOGIN_PER_IP_PER_HOUR,
  RESET_CODE_REFUSAL_AFTER_MS,
  RESET_PER_IP_PER_HOUR,
  SIGNUP_PER_IP_PER_HOUR,
} from "./password.constants";
import { hashResetToken } from "./reset-token";

const TOO_MANY_LOGINS = "Too many sign-in attempts; try again later";
const TOO_MANY_SIGNUPS = "Too many sign-ups; try again later";
const TOO_MANY_RESETS = "Too many password reset requests; try again later";

const IDENTITIES_FOR_METHODS = {
  authIdentities: { select: { provider: true, createdAt: true } },
} as const;

// =============================================================================
// Email + password for talents and producers (round 4, AUTH-CONTRACT.md).
// -----------------------------------------------------------------------------
//   signup  — one write: account + consent + confirmed role + referral seat
//             (AuthService.createAccount, the role write of POST /auth/role);
//             UX phase B1: with no type yet when no role is sent.
//             emailVerifiedAt stays NULL (owner decision d) and, UX phase
//             B1, the account must prove the address by code
//             (email-verification.service.ts).
//   login   — INVALID_CREDENTIALS for an unknown email, a wrong password, an
//             account with no password (Apple/Google or email code only) and
//             an admin's email alike: same body, a real scrypt every time,
//             so the answer never says whether or how an address signs in.
//             A deleted account answers ACCOUNT_LOCKED only to its password.
//             The per-address failure budget is taken BEFORE the scrypt and
//             given back on success, so a parallel burst checks at most the
//             budget's worth of passwords; the pair is issued only at the
//             session version read with the hash (a reset that commits in
//             between wins).
//   forgot  — 204 whatever happens, after FORGOT_ANSWER_AFTER_MS whatever
//             happens; UX phase B1: a 6-digit code (no longer a link) only
//             to a live non-admin account that has a password or signs in by
//             email code, and only outside the resend cooldown.
//   reset   — the code with its address (or, until those expire, a link
//             emailed before codes), once: sets the password, proves the
//             address, ends every session, signs in.
// Passwords, codes, tokens and links are never logged; addresses only
// redacted.
// =============================================================================

@Injectable()
export class PasswordAuthService {
  private readonly logger = new Logger(PasswordAuthService.name);
  /** Seam for tests: how long forgot() takes to answer. */
  protected readonly forgotAnswerAfterMs: number = FORGOT_ANSWER_AFTER_MS;
  protected readonly resetRefusalAfterMs: number = RESET_CODE_REFUSAL_AFTER_MS;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly hasher: PasswordHasher,
    private readonly codes: AccountCodeService,
  ) {}

  async signup(
    input: PasswordSignupInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    await this.limitIp(
      RATE_LIMIT_SCOPES.SIGNUP_IP,
      ctx,
      SIGNUP_PER_IP_PER_HOUR,
      TOO_MANY_SIGNUPS,
    );
    assertStrongPassword(input.password);
    // Any row with the address, however it signs in (deleted and admin
    // included), is an account in use.
    const taken = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (taken) throw emailInUse();

    const passwordHash = await this.hasher.hash(input.password);
    let user: User;
    try {
      user = await this.auth.createAccount(
        {
          email: input.email,
          emailVerified: false,
          passwordHash,
          role: input.role,
          referralCode: input.referralCode,
          deviceId: input.deviceId,
          consent: input.consent,
        },
        ctx,
      );
    } catch (err) {
      // A parallel sign-up (any method) took the address first.
      if (isUniqueViolation(err)) throw emailInUse();
      throw err;
    }
    return this.auth.issueSession(user, ctx, true);
  }

  async login(
    input: PasswordLoginInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    const now = new Date();
    await this.limitIp(
      RATE_LIMIT_SCOPES.LOGIN_IP,
      ctx,
      LOGIN_PER_IP_PER_HOUR,
      TOO_MANY_LOGINS,
    );
    // Failed logins per address: refused once the hour's budget is spent,
    // whether or not the next password would be right. The attempt takes
    // its slot atomically BEFORE the password is checked, so N parallel
    // attempts check at most the budget's worth of passwords; an attempt
    // that turns out not to be a failure gives its slot back.
    const failures = `${RATE_LIMIT_SCOPES.LOGIN_EMAIL}:${input.email}`;
    await consumeAuthRateLimit(
      this.prisma,
      failures,
      LOGIN_FAILURES_PER_EMAIL_PER_HOUR,
      now,
      TOO_MANY_LOGINS,
    );
    const notAFailure = () => refundAuthRateLimit(this.prisma, failures);

    const found = await this.prisma.user.findUnique({
      where: { email: input.email },
    });
    // Admins never sign in here: their address answers as an unknown one.
    const user = found && found.role !== "ADMIN" ? found : null;
    // No account, or one without a password: verified against the dummy
    // hash, so the time taken is the same as for a real wrong password.
    let matches: boolean;
    try {
      matches = await this.hasher.verifyOrDummy(
        input.password,
        user?.passwordHash ?? null,
      );
    } catch (err) {
      // AUTH_BUSY: nothing was checked.
      await notAFailure();
      throw err;
    }

    // One answer for an unknown email, a wrong password and an account
    // without a password: naming the last would tell anyone the address is
    // registered (the app's message points to Forgot password and to
    // Apple/Google instead).
    if (!user || !matches) throw invalidCredentials();
    await notAFailure();
    // Decision H: a deleted account is locked; only the password's owner
    // learns that, as only the code's owner does on the code door. Update
    // 5: within the 30 days after the deletion the password restores it.
    const restored =
      user.deletedAt !== null
        ? await this.auth.restoreOrLock(user, accountLocked)
        : null;
    const signedIn = restored?.user ?? user;

    try {
      // At the version read with the hash: if a reset (or the takeover
      // guard) committed since, this password is no longer the account's.
      return await this.auth.issueSession(signedIn, ctx, false, {
        sessionVersion: user.sessionVersion,
        restored,
      });
    } catch (err) {
      if (err instanceof SessionVersionChangedError) {
        throw invalidCredentials();
      }
      throw err;
    }
  }

  /**
   * The answer (204, or a 429 from the limits, which say nothing about the
   * account) comes FORGOT_ANSWER_AFTER_MS after the limits, never sooner or
   * later: the lookup, the code insert and the email run alongside and
   * normally finish well within it. One that takes longer (a slow email
   * provider) carries on after the answer and logs its failure, so the
   * answer's timing never tells an address with an account from one
   * without.
   */
  async forgot(
    input: PasswordForgotInput,
    ctx: AuthContext = {},
  ): Promise<void> {
    const now = new Date();
    await this.limitIp(
      RATE_LIMIT_SCOPES.FORGOT_IP,
      ctx,
      FORGOT_PER_IP_PER_HOUR,
      TOO_MANY_RESETS,
    );
    await consumeAuthRateLimit(
      this.prisma,
      `${RATE_LIMIT_SCOPES.FORGOT_EMAIL}:${input.email}`,
      FORGOT_PER_EMAIL_PER_HOUR,
      now,
      TOO_MANY_RESETS,
    );

    const answerAt = sleep(this.forgotAnswerAfterMs);
    void this.sendResetCode(input).catch((err: unknown) => {
      this.logger.error(
        `Password reset for ${redactEmail(input.email)} failed: ${(err as Error).message}`,
      );
    });
    await answerAt;
  }

  /**
   * The work behind forgot(): a code to an eligible account, else nothing.
   * Inside the resend cooldown nothing is sent either (the code already sent
   * stays valid): the answer is 204 regardless, so a cooldown cannot tell
   * who has an account.
   */
  private async sendResetCode(input: PasswordForgotInput): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      include: IDENTITIES_FOR_METHODS,
    });
    // No account, an admin, a deleted (locked) account, or one that signs in
    // with Apple/Google only: the same 204, and nothing is sent.
    if (!user || user.role === "ADMIN" || user.deletedAt) return;
    if (user.passwordHash === null && isSocialOnly(user)) return;

    try {
      await this.codes.send(
        {
          id: user.id,
          email: input.email,
          // As the login code: the account's own saved language.
          locale: toLoginLocale(user.locale ?? input.locale),
        },
        "PASSWORD_RESET",
      );
    } catch (err) {
      // The answer is 204 regardless: anything else would tell who has an
      // account. The unsent code is gone; asking again sends a new one.
      this.logger.error(
        `Password reset email to ${redactEmail(input.email)} failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * UX phase B1: a reset with the emailed code (`{ email, code,
   * newPassword }`), or with a link emailed before codes replaced links
   * (`{ token, password }`, until those expire).
   */
  async reset(
    input: PasswordResetInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    await this.limitIp(
      RATE_LIMIT_SCOPES.RESET_IP,
      ctx,
      RESET_PER_IP_PER_HOUR,
      TOO_MANY_RESETS,
    );
    return "code" in input
      ? this.resetWithCode(input, ctx)
      : this.resetWithLink(input, ctx);
  }

  /**
   * Every way the code or the address can fail answers RESET_CODE_INVALID:
   * a finer answer would tell who has an account. The password policy is
   * checked first, so a weak password spends no attempt; a correct code on
   * a deleted account is used up and the lock named, as the link did.
   * UX phase B1 security review: that answer comes RESET_CODE_REFUSAL_AFTER_MS
   * after the check starts, never sooner, so a wrong code at an address with
   * a live code, an address without one, an admin's and an unknown one take
   * the same time (as forgot pads its answer).
   */
  private async resetWithCode(
    input: PasswordResetWithCodeInput,
    ctx: AuthContext,
  ): Promise<TokenPair> {
    assertStrongPassword(input.newPassword);
    const refuseAt = sleep(this.resetRefusalAfterMs);
    const refuse = async () => {
      await refuseAt;
      return resetCodeInvalid();
    };

    const found = await this.prisma.user.findUnique({
      where: { email: input.email },
    });
    // Admins never get a code; one that somehow exists is not a code. An
    // unknown address still runs the budget and attempt statements (on no
    // code row), keyed by the address typed.
    const user = found && found.role !== "ADMIN" ? found : null;
    const checked = await this.codes.check(
      { userId: user?.id ?? "", address: input.email },
      "PASSWORD_RESET",
      input.code,
    );
    if (!user || !checked.ok) throw await refuse();
    const { codeHash } = checked;

    // Update 5: within the 30 days after a deletion the reset goes ahead and
    // restores the account; past it the code is used up and the lock named.
    const accountRestored = user.deletedAt !== null;
    if (accountRestored && !isRestorable(user, new Date())) {
      await this.prisma.$transaction((tx) =>
        this.codes.consume(tx, user.id, "PASSWORD_RESET", codeHash),
      );
      throw accountLocked();
    }

    let passwordHash: string;
    try {
      passwordHash = await this.hasher.hash(input.newPassword);
    } catch (err) {
      // AUTH_BUSY: nothing was changed; the retry gets its attempt back.
      await this.codes.release(user.id, "PASSWORD_RESET", codeHash);
      throw err;
    }
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      // Single use: of parallel resets with one code exactly one wins.
      if (
        !(await this.codes.consume(tx, user.id, "PASSWORD_RESET", codeHash))
      ) {
        return null;
      }
      // Any link still outstanding dies with it, and a pending
      // verification code is moot: the reset proves the address.
      await tx.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: now },
      });
      await tx.accountCode.deleteMany({
        where: { userId: user.id, purpose: "EMAIL_VERIFICATION" },
      });
      return this.setPasswordInTx(tx, user, passwordHash, now);
    });
    if (!updated) throw await refuse();

    const restored = accountRestored
      ? await this.auth.restoreOrLock(updated, accountLocked)
      : null;
    const signedIn = restored?.user ?? updated;
    await this.tokens.revokeAllSessionsForUser(updated.id);
    return this.auth.issueSession(signedIn, ctx, false, { restored });
  }

  /** A link emailed before codes replaced links: answers exactly as before. */
  private async resetWithLink(
    input: PasswordResetWithLinkInput,
    ctx: AuthContext,
  ): Promise<TokenPair> {
    const now = new Date();
    const row = input.token
      ? await this.prisma.passwordResetToken.findUnique({
          where: { tokenHash: hashResetToken(input.token) },
          include: { user: true },
        })
      : null;
    // Admins never get a link; one that somehow exists is not a link.
    if (!row || row.usedAt !== null || row.user.role === "ADMIN") {
      throw resetTokenInvalid();
    }
    if (row.expiresAt.getTime() <= now.getTime()) {
      throw new ResetTokenExpiredError(
        "Reset link expired",
        "This password reset link has expired. Ask for a new one.",
      );
    }
    // The link is checked first, so a dead link is said before the user
    // retypes a password; a weak one leaves the link usable.
    assertStrongPassword(input.password);

    // Decision H, as the code door: the link proves the mailbox, is used up,
    // and the locked account is named; nothing on it changes. Update 5:
    // within the 30 days after the deletion the reset restores it instead.
    const accountRestored = row.user.deletedAt !== null;
    if (accountRestored && !isRestorable(row.user, now)) {
      await this.prisma.passwordResetToken.updateMany({
        where: { id: row.id, usedAt: null },
        data: { usedAt: now },
      });
      throw accountLocked();
    }

    const passwordHash = await this.hasher.hash(input.password);
    const user = await this.prisma.$transaction(async (tx) => {
      // Single use: of parallel resets with one link exactly one wins.
      const { count } = await tx.passwordResetToken.updateMany({
        where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (count === 0) return null;
      // Every other outstanding link of the account dies with it, and so
      // does a reset code sent since.
      await tx.passwordResetToken.updateMany({
        where: { userId: row.userId, usedAt: null },
        data: { usedAt: now },
      });
      await tx.accountCode.deleteMany({ where: { userId: row.userId } });
      return this.setPasswordInTx(tx, row.user, passwordHash, now);
    });
    if (!user) throw resetTokenInvalid();

    const restored = accountRestored
      ? await this.auth.restoreOrLock(user, accountLocked)
      : null;
    const signedIn = restored?.user ?? user;
    await this.tokens.revokeAllSessionsForUser(user.id);
    return this.auth.issueSession(signedIn, ctx, false, { restored });
  }

  /**
   * The password write of a reset, in its transaction. The code or link
   * proved the inbox (decision d records it here): a first proof is the
   * takeover guard too (unverified identities unlinked). Either way the
   * session version moves in the same write as the password: no session can
   * be minted from the old password or an older refresh token after this
   * commits (token.service.ts).
   */
  private setPasswordInTx(
    tx: Prisma.TransactionClient,
    user: User,
    passwordHash: string,
    now: Date,
  ): Promise<User> {
    if (user.emailVerifiedAt === null) {
      return proveAddressInTx(tx, user.id, {
        emailVerifiedAt: now,
        passwordHash,
      });
    }
    return tx.user.update({
      where: { id: user.id },
      data: { passwordHash, sessionVersion: { increment: 1 } },
    });
  }

  private async limitIp(
    scope: string,
    ctx: AuthContext,
    limit: number,
    title: string,
  ): Promise<void> {
    if (!ctx.ip) return;
    await consumeAuthRateLimit(
      this.prisma,
      `${scope}:${rateLimitIpKey(ctx.ip)}`,
      limit,
      new Date(),
      title,
    );
  }
}

/** WEAK_PASSWORD with what the policy is, so the app can say it. */
export function assertStrongPassword(password: string): void {
  const reason = passwordProblem(password);
  if (!reason) return;
  throw new WeakPasswordError(
    "Weak password",
    `Use ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters, not only spaces.`,
    {
      reason,
      minLength: PASSWORD_MIN_LENGTH,
      maxLength: PASSWORD_MAX_LENGTH,
    },
  );
}

function emailInUse(): EmailInUseError {
  return new EmailInUseError(
    "Email in use",
    "An account already uses this email. Sign in instead.",
  );
}

function invalidCredentials(): InvalidCredentialsError {
  return new InvalidCredentialsError(
    "Invalid email or password",
    "The email or password is incorrect.",
  );
}

function resetCodeInvalid(): ResetCodeInvalidError {
  return new ResetCodeInvalidError(
    "Reset code invalid",
    "That code is wrong or has expired. Check it, or ask for a new one.",
  );
}

function resetTokenInvalid(): ResetTokenInvalidError {
  return new ResetTokenInvalidError(
    "Reset link invalid",
    "This password reset link is not valid or was already used.",
  );
}

function accountLocked(): AccountLockedError {
  return new AccountLockedError(
    "Account locked",
    "This account was deleted and is locked. Contact support to restore it.",
  );
}
