import { Injectable } from "@nestjs/common";
import type { User } from "@prisma/client";

import type {
  EmailStatusInput,
  EmailStatusResult,
  LoginLocale,
  OtpRequestInput,
  OtpVerifyInput,
  RefreshInput,
  SetRoleInput,
  TokenPair,
  UserRole,
} from "@shared";
import { isKnownLegalVersion } from "@shared";

import { isUniqueViolation } from "../../common/errors/prisma-errors";
import { rateLimitIpKey } from "../../common/net/rate-limit-ip-key";
import {
  AccountExistsError,
  AccountLockedError,
  AdminAuthRequiredError,
  ConsentVersionUnknownError,
  ProfileLockedRoleSwitchError,
  SignupRequiredError,
} from "../../common/errors/domain-errors";
import { AppConfigService } from "../../config/config.service";
import { PrismaService } from "../../infra/prisma/prisma.service";
import {
  lockUserForRoleWrite,
  ReferralRedemptionService,
  type RedemptionPlan,
} from "../referral/referral-redemption.service";
import { UsersService } from "../users/users.service";

import { consumeAuthRateLimit } from "./auth-rate-limit";
import {
  accountExists,
  FINISHED_ACCOUNT_INCLUDE,
  FINISHED_ACCOUNT_SELECT,
  finishedAccountRole,
  type FinishedAccountCandidate,
} from "./finished-account";
import { RATE_LIMIT_SCOPES } from "./otp/otp.constants";
import { OtpService } from "./otp/otp.service";
import { TokenService } from "./tokens/token.service";

export interface AuthContext {
  readonly userAgent?: string;
  readonly ip?: string;
}

// The mobile doors. Admin accounts use /v1/admin/auth/* exclusively.
const MOBILE_ROLES = ["TALENT", "PRODUCER"] as const;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly users: UsersService,
    private readonly config: AppConfigService,
    private readonly referrals: ReferralRedemptionService,
  ) {}

  /**
   * Round 4 set 2 (§1.1): does this address already have an account? True
   * for a finished account or a live admin (finished-account.ts); false for
   * no row, a half-made row and a deleted one — exactly the addresses verify
   * without a signup block signs in (or sends to the back office). Writes
   * nothing but its own rate-limit counters, and sends no email.
   */
  async emailStatus(
    input: EmailStatusInput,
    ctx: AuthContext = {},
  ): Promise<EmailStatusResult> {
    const now = new Date();
    const title = "Too many email checks; try again later";
    const limits = this.config.emailStatus;
    if (ctx.ip) {
      await consumeAuthRateLimit(
        this.prisma,
        `${RATE_LIMIT_SCOPES.STATUS_IP}:${rateLimitIpKey(ctx.ip)}`,
        limits.maxPerIpPerHour,
        now,
        title,
      );
    }
    await consumeAuthRateLimit(
      this.prisma,
      `${RATE_LIMIT_SCOPES.STATUS_EMAIL}:${input.email}`,
      limits.maxPerHour,
      now,
      title,
    );

    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: FINISHED_ACCOUNT_SELECT,
    });
    return { exists: accountExists(user) };
  }

  async requestOtp(
    input: OtpRequestInput,
    ctx: AuthContext = {},
  ): Promise<void> {
    // The response is 204 either way, so looking the account up here leaks
    // nothing; it only picks the language and the copy of the email —
    // sign-in for an address that has an account (the same answer as
    // email/status), "create your account" otherwise.
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { locale: true, ...FINISHED_ACCOUNT_SELECT },
    });
    await this.otp.request(input.email, {
      locale: toLoginLocale(existing?.locale ?? input.locale),
      ip: ctx.ip,
      purpose: accountExists(existing) ? "SIGN_IN" : "SIGN_UP",
    });
  }

  async verifyOtp(
    input: OtpVerifyInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    const { email } = input;

    // Consent versions are validated BEFORE an attempt is spent — a stale
    // client with an unknown legal version gets a clean 400 and can retry
    // with the same code.
    if (input.signup) {
      this.assertKnownConsentVersions(input.signup.consent);
    }

    const codeHash = await this.otp.check(email, input.code);

    const existing = await this.prisma.user.findUnique({
      where: { email },
      include: FINISHED_ACCOUNT_INCLUDE,
    });
    await this.refuseWithoutConsuming(email, codeHash, existing, input.signup);

    await this.otp.consume(email, codeHash);

    const { user, created } = existing
      ? { user: existing, created: false }
      : await this.createUserWithConsent(
          email,
          input.signup as NonNullable<OtpVerifyInput["signup"]>,
        );

    // Decision H: a deleted account is locked, not gone. The code is consumed
    // first so the door never reveals account state to someone without the
    // mailbox in hand.
    if (user.deletedAt) {
      throw new AccountLockedError(
        "Account locked",
        "This account was deleted and is locked. Contact support to restore it.",
      );
    }

    if (user.role === "ADMIN") {
      throw new AdminAuthRequiredError(
        "Admin accounts sign in through the back office.",
      );
    }

    const verified =
      user.emailVerifiedAt === null
        ? await this.prisma.user.update({
            where: { id: user.id },
            data: { emailVerifiedAt: new Date() },
          })
        : user;

    const signedIn =
      input.signup && !created
        ? await this.applySignup(verified, input.signup)
        : verified;

    const pair = await this.tokens.issuePair({
      userId: signedIn.id,
      role: signedIn.role,
      userAgent: ctx.userAgent,
      ip: ctx.ip,
    });

    return {
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      expiresIn: pair.expiresIn,
      user: toTokenUser(signedIn),
      isNewAccount: created,
    };
  }

  async setRole(
    userId: string,
    input: SetRoleInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    try {
      return await this.applyRole(userId, input, ctx);
    } catch (err) {
      // Two role calls raced on one user's first redemption: the loser's
      // insert hit the unique userId and rolled back with its seat. Run
      // again: it now finds the winner's redemption and takes nothing.
      if (!isUniqueViolation(err)) throw err;
      return this.applyRole(userId, input, ctx);
    }
  }

  private async applyRole(
    userId: string,
    input: SetRoleInput,
    ctx: AuthContext,
  ): Promise<TokenPair> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        talentProfile: true,
        producerProfile: true,
        referralRedemption: { select: { id: true } },
      },
    });

    if (user.role === "ADMIN") {
      throw new ProfileLockedRoleSwitchError(
        "Admin accounts cannot change role via this endpoint.",
      );
    }

    const hasTalent =
      user.talentProfile !== null && user.talentProfile.deletedAt === null;
    const hasProducer =
      user.producerProfile !== null && user.producerProfile.deletedAt === null;
    const alreadyConfirmed =
      user.role === input.role && user.roleConfirmedAt !== null;

    if (!alreadyConfirmed) {
      if (input.role === "TALENT" && hasProducer) {
        throw new ProfileLockedRoleSwitchError(
          "Cannot switch to TALENT while an active producer profile exists.",
        );
      }
      if (input.role === "PRODUCER" && hasTalent) {
        throw new ProfileLockedRoleSwitchError(
          "Cannot switch to PRODUCER while an active talent profile exists.",
        );
      }
    }

    // Talent referral program (contract §4). Only a talent still without a
    // talent profile and without a redemption is asked for a code: existing
    // talents and repeat calls are never affected. Every refusal is thrown
    // here, before anything is written.
    const plan: RedemptionPlan | null =
      input.role === "TALENT" && !hasTalent && !user.referralRedemption
        ? await this.referrals.prepare({
            userId,
            email: user.email,
            talentConfirmedAt:
              user.role === "TALENT" ? user.roleConfirmedAt : null,
            referralCode: input.referralCode,
            deviceId: input.deviceId,
            ip: ctx.ip,
          })
        : null;
    // Leaving TALENT may give the seat back; releaseInTx decides on the
    // state it reads under the row lock.
    const mayRelease =
      input.role !== "TALENT" && user.referralRedemption !== null;

    if (alreadyConfirmed) {
      // Already confirmed: accountType is immutable once set, but a
      // pre-backfill NULL may be filled in by a re-confirm from the new
      // funnel (zod already guarantees role/accountType consistency).
      const fill = input.accountType !== undefined && user.accountType === null;
      if (!fill && !plan && !mayRelease) return this.reissueFor(user, ctx);
      const updated = await this.prisma.$transaction(async (tx) => {
        await lockUserForRoleWrite(tx, userId);
        if (mayRelease) await this.referrals.releaseInTx(tx, userId);
        if (plan) await this.referrals.redeemInTx(tx, userId, plan);
        return tx.user.update({
          where: { id: userId },
          data: fill ? { accountType: input.accountType } : {},
        });
      });
      return this.reissueFor(updated, ctx);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      // One role write per user at a time, reading inside the lock: a
      // TALENT+code call and a PRODUCER call (or two identical calls) can
      // no longer interleave their reads and writes.
      await lockUserForRoleWrite(tx, userId);
      if (input.role !== "TALENT") await this.referrals.releaseInTx(tx, userId);
      if (plan) await this.referrals.redeemInTx(tx, userId, plan);
      const fresh = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { roleConfirmedAt: true },
      });
      return tx.user.update({
        where: { id: userId },
        data: {
          role: input.role as UserRole,
          roleConfirmedAt: fresh.roleConfirmedAt ?? new Date(),
          // The account type must follow the role — a TALENT→PRODUCER switch
          // cannot keep ADULT_TALENT. When an old client omits the field,
          // write NULL rather than let the previous role's value survive;
          // NULL keeps the "repairable later" semantics of the backfill and
          // the fill-on-reconfirm branch above.
          accountType: input.accountType ?? null,
        },
      });
    });

    return this.reissueFor(updated, ctx);
  }

  async refresh(
    input: RefreshInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    const rotated = await this.tokens.rotate(input.refreshToken, ctx, {
      allowRoles: MOBILE_ROLES,
    });
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: rotated.userId },
    });

    return {
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
      expiresIn: rotated.expiresIn,
      user: toTokenUser(user),
    };
  }

  /**
   * The answers to a CORRECT code that sign nobody in. Neither consumes the
   * code, and both give back the attempt check() spent, so the app's
   * immediate retry with the same code works even at the attempt cap.
   */
  private async refuseWithoutConsuming(
    email: string,
    codeHash: string,
    existing: FinishedAccountCandidate | null,
    signup: OtpVerifyInput["signup"],
  ): Promise<void> {
    // An address with no account never gets one silently: the app must come
    // back with name + consent, and that retry needs no new email.
    // Round 4 set 2 (§1.2): "no account" is what email/status calls
    // `exists: false` — no row, or a half-made row (no live profile for its
    // role), which then completes sign-up with the signup block as before.
    // A deleted row is not asked to sign up: it goes on to ACCOUNT_LOCKED.
    // §1.3: the code is also held open for the sign-up screens.
    const noAccount =
      !existing || (existing.deletedAt === null && !accountExists(existing));
    if (noAccount && !signup) {
      await this.otp.release(email, codeHash);
      await this.otp.holdForSignup(email, codeHash);
      throw new SignupRequiredError(
        "Signup required",
        "No account uses this email yet. Accept the terms to create one.",
      );
    }

    // Round 4 (A1): a signup on a finished account (see finished-account.ts)
    // is a mistake, not a login. Say so — only after the code check, so no
    // one can probe which emails exist — and leave the account untouched:
    // the app offers "Sign in", which retries with the same code and no
    // signup block. Half-made rows, admins and locked accounts are not
    // finished and go on exactly as before.
    const finishedRole =
      existing && signup ? finishedAccountRole(existing) : null;
    if (finishedRole) {
      await this.otp.release(email, codeHash);
      throw new AccountExistsError(
        "Account exists",
        "This email already has an account. Sign in with the same code.",
        { role: finishedRole },
      );
    }
  }

  private async reissueFor(user: User, ctx: AuthContext): Promise<TokenPair> {
    await this.tokens.revokeAllForUser(user.id);
    const pair = await this.tokens.issuePair({
      userId: user.id,
      role: user.role,
      userAgent: ctx.userAgent,
      ip: ctx.ip,
    });
    return {
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      expiresIn: pair.expiresIn,
      user: toTokenUser(user),
    };
  }

  /**
   * Create the account and its TERMS + PRIVACY consent rows in ONE write, so
   * an account can never exist without the consent it was created under.
   * Returns whether this call created it (QA P-12/T-31: the client tells a
   * real signup apart from a signup attempt on an existing address).
   */
  private async createUserWithConsent(
    email: string,
    signup: NonNullable<OtpVerifyInput["signup"]>,
  ): Promise<{ user: User; created: boolean }> {
    const { consent } = signup;
    try {
      const user = await this.prisma.user.create({
        data: {
          email,
          emailVerifiedAt: new Date(),
          role: "TALENT",
          locale: consent.locale,
          fullName: signup.fullName,
          consents: {
            create: [
              {
                doc: "TERMS",
                version: consent.termsVersion,
                locale: consent.locale,
              },
              {
                doc: "PRIVACY",
                version: consent.privacyVersion,
                locale: consent.locale,
              },
            ],
          },
        },
      });
      return { user, created: true };
    } catch (err) {
      // Two verifies raced on a brand-new address: the loser reads the
      // winner's row and continues as an existing-account signup.
      if ((err as { code?: string }).code === "P2002") {
        const user = await this.prisma.user.findUnique({ where: { email } });
        if (user) return { user, created: false };
      }
      throw err;
    }
  }

  private assertKnownConsentVersions(consent: {
    termsVersion: string;
    privacyVersion: string;
  }): void {
    for (const version of [consent.termsVersion, consent.privacyVersion]) {
      if (!isKnownLegalVersion(version)) {
        throw new ConsentVersionUnknownError(
          "Unknown legal document version",
          `Version ${version} is not an accepted legal document version.`,
        );
      }
    }
  }

  /**
   * Signup block on an EXISTING row that is not an account yet: a half-made
   * sign-up (no live profile for its role), or the row a racing verify just
   * created. Nobody's account reaches here — a finished one gets
   * ACCOUNT_EXISTS, a deleted one ACCOUNT_LOCKED and an admin
   * ADMIN_AUTH_REQUIRED first — so this is someone filling in the sign-up
   * screens again, and what they typed now wins: the name and the consent's
   * language go onto the row, replacing whatever the abandoned attempt left.
   * Consent rows stay append-only: a fresh acceptance is recorded.
   * Returns the updated row, so the token pair reports the new locale.
   */
  private async applySignup(
    user: User,
    signup: NonNullable<OtpVerifyInput["signup"]>,
  ): Promise<User> {
    await this.users.recordConsent(
      user.id,
      [
        { doc: "TERMS", version: signup.consent.termsVersion },
        { doc: "PRIVACY", version: signup.consent.privacyVersion },
      ],
      signup.consent.locale,
    );
    return this.prisma.user.update({
      where: { id: user.id },
      data: { fullName: signup.fullName, locale: signup.consent.locale },
    });
  }
}

export function toLoginLocale(locale: string | undefined): LoginLocale {
  return locale === "en" ? "en" : "ar";
}

/** TokenPair.user, for every mobile token response (the one place it is built). */
function toTokenUser(user: User): TokenPair["user"] {
  return {
    id: user.id,
    role: user.role,
    roleConfirmed: user.roleConfirmedAt !== null,
    locale: user.locale,
    fullName: user.fullName,
  };
}
