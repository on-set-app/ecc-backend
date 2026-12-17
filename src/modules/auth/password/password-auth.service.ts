import { Inject, Injectable, Logger } from "@nestjs/common";
import type { User } from "@prisma/client";

import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  passwordProblem,
  type PasswordForgotInput,
  type PasswordLoginInput,
  type PasswordResetInput,
  type PasswordSignupInput,
  type TokenPair,
} from "@shared";

import {
  AccountLockedError,
  EmailInUseError,
  InvalidCredentialsError,
  ResetTokenExpiredError,
  ResetTokenInvalidError,
  WeakPasswordError,
} from "../../../common/errors/domain-errors";
import { isUniqueViolation } from "../../../common/errors/prisma-errors";
import { rateLimitIpKey } from "../../../common/net/rate-limit-ip-key";
import { AppConfigService } from "../../../config/config.service";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { consumeAuthRateLimit, peekAuthRateLimit } from "../auth-rate-limit";
import { AuthService, toLoginLocale, type AuthContext } from "../auth.service";
import { redactEmail } from "../email/redact-email";
import { RATE_LIMIT_SCOPES } from "../otp/otp.constants";
import { EMAIL_PORT, type EmailPort } from "../ports/email.port";
import { isSocialOnly } from "../sign-in-methods";
import { TokenService } from "../tokens/token.service";

import { PasswordHasher } from "./password-hasher";
import {
  FORGOT_PER_EMAIL_PER_HOUR,
  FORGOT_PER_IP_PER_HOUR,
  LOGIN_FAILURES_PER_EMAIL_PER_HOUR,
  LOGIN_PER_IP_PER_HOUR,
  RESET_PER_IP_PER_HOUR,
  RESET_TOKEN_TTL_MINUTES,
  SIGNUP_PER_IP_PER_HOUR,
} from "./password.constants";
import { hashResetToken, newResetToken, resetLink } from "./reset-token";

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
//             (AuthService.createAccount, the role write of POST /auth/role).
//             emailVerifiedAt stays NULL (owner decision d).
//   login   — INVALID_CREDENTIALS for an unknown email, a wrong password, an
//             account with no password (Apple/Google or email code only) and
//             an admin's email alike: same body, a real scrypt every time,
//             so the answer never says whether or how an address signs in.
//             A deleted account answers ACCOUNT_LOCKED only to its password.
//   forgot  — 204 whatever happens; a link only to a live non-admin account
//             that has a password or signs in by email code.
//   reset   — the link's token, once, within 60 minutes: sets the password,
//             proves the address, ends every session, signs in.
// Passwords, tokens and links are never logged; addresses only redacted.
// =============================================================================

@Injectable()
export class PasswordAuthService {
  private readonly logger = new Logger(PasswordAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly hasher: PasswordHasher,
    private readonly config: AppConfigService,
    @Inject(EMAIL_PORT) private readonly email: EmailPort,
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
    // whether or not the next password would be right.
    const failures = `${RATE_LIMIT_SCOPES.LOGIN_EMAIL}:${input.email}`;
    await peekAuthRateLimit(
      this.prisma,
      failures,
      LOGIN_FAILURES_PER_EMAIL_PER_HOUR,
      now,
      TOO_MANY_LOGINS,
    );

    const found = await this.prisma.user.findUnique({
      where: { email: input.email },
    });
    // Admins never sign in here: their address answers as an unknown one.
    const user = found && found.role !== "ADMIN" ? found : null;
    // No account, or one without a password: verified against the dummy
    // hash, so the time taken is the same as for a real wrong password.
    const matches = await this.hasher.verifyOrDummy(
      input.password,
      user?.passwordHash ?? null,
    );

    // One answer for an unknown email, a wrong password and an account
    // without a password: naming the last would tell anyone the address is
    // registered (the app's message points to Forgot password and to
    // Apple/Google instead).
    if (!user || !matches) {
      await consumeAuthRateLimit(
        this.prisma,
        failures,
        LOGIN_FAILURES_PER_EMAIL_PER_HOUR,
        now,
        TOO_MANY_LOGINS,
      );
      throw new InvalidCredentialsError(
        "Invalid email or password",
        "The email or password is incorrect.",
      );
    }
    // Decision H: a deleted account is locked; only the password's owner
    // learns that, as only the code's owner does on the code door.
    if (user.deletedAt) throw accountLocked();

    return this.auth.issueSession(user, ctx, false);
  }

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

    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      include: IDENTITIES_FOR_METHODS,
    });
    // No account, an admin, a deleted (locked) account, or one that signs in
    // with Apple/Google only: the same 204, and nothing is sent.
    if (!user || user.role === "ADMIN" || user.deletedAt) return;
    if (user.passwordHash === null && isSocialOnly(user)) return;

    const token = newResetToken();
    const row = await this.prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashResetToken(token),
        expiresAt: new Date(now.getTime() + RESET_TOKEN_TTL_MINUTES * 60_000),
      },
      select: { id: true },
    });
    try {
      await this.email.sendPasswordReset({
        to: input.email,
        link: resetLink(this.config.passwordReset.urlBase, token),
        // As the login code: the account's own saved language.
        locale: toLoginLocale(user.locale ?? input.locale),
        expiresInMinutes: RESET_TOKEN_TTL_MINUTES,
      });
    } catch (err) {
      // Still 204: answering otherwise would tell who has an account. The
      // unsent link is dropped; asking again sends a new one.
      await this.prisma.passwordResetToken
        .delete({ where: { id: row.id } })
        .catch(() => undefined);
      this.logger.error(
        `Password reset email to ${redactEmail(input.email)} failed: ${(err as Error).message}`,
      );
    }
  }

  async reset(
    input: PasswordResetInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    const now = new Date();
    await this.limitIp(
      RATE_LIMIT_SCOPES.RESET_IP,
      ctx,
      RESET_PER_IP_PER_HOUR,
      TOO_MANY_RESETS,
    );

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
    // and the locked account is named; nothing on it changes.
    if (row.user.deletedAt) {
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
      // Every other outstanding link of the account dies with it.
      await tx.passwordResetToken.updateMany({
        where: { userId: row.userId, usedAt: null },
        data: { usedAt: now },
      });
      return tx.user.update({
        where: { id: row.userId },
        data: {
          passwordHash,
          // The link proved the inbox (decision d records it here).
          emailVerifiedAt: row.user.emailVerifiedAt ?? now,
        },
      });
    });
    if (!user) throw resetTokenInvalid();

    await this.tokens.revokeAllSessionsForUser(user.id);
    return this.auth.issueSession(user, ctx, false);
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
