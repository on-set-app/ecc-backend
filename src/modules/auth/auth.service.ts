import { Injectable } from "@nestjs/common";
import type { User } from "@prisma/client";

import type {
  OtpRequestInput,
  OtpVerifyInput,
  RefreshInput,
  SetRoleInput,
  TokenPair,
  UserRole,
} from "@shared";
import { isKnownLegalVersion } from "@shared";

import {
  AccountLockedError,
  AdminAuthRequiredError,
  ConsentVersionUnknownError,
  ProfileLockedRoleSwitchError,
} from "../../common/errors/domain-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { UsersService } from "../users/users.service";

import { OtpService } from "./otp/otp.service";
import { TokenService } from "./tokens/token.service";
import { normalizeEgyptPhone } from "./otp/phone";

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
  ) {}

  async requestOtp(input: OtpRequestInput): Promise<void> {
    const phone = normalizeEgyptPhone(input.phone);
    await this.otp.request(phone);
  }

  async verifyOtp(
    input: OtpVerifyInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    const phone = normalizeEgyptPhone(input.phone);

    // Consent versions are validated BEFORE the OTP is consumed — a stale
    // client with an unknown legal version gets a clean 400 and can retry
    // with the same code instead of burning it.
    if (input.signup) {
      this.assertKnownConsentVersions(input.signup.consent);
    }

    await this.otp.verify(phone, input.code);

    const { user, created } = await this.findOrCreateUserByPhone(phone);

    // Decision H: a deleted account is locked, not gone. The OTP is consumed
    // first so the door never reveals account state to someone without the
    // phone in hand.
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

    if (input.signup) {
      await this.applySignup(user, input.signup);
    }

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
      isNewAccount: created,
    };
  }

  async setRole(
    userId: string,
    input: SetRoleInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { talentProfile: true, producerProfile: true },
    });

    if (user.role === "ADMIN") {
      throw new ProfileLockedRoleSwitchError(
        "Admin accounts cannot change role via this endpoint.",
      );
    }

    if (user.role === input.role && user.roleConfirmedAt !== null) {
      // Already confirmed: accountType is immutable once set, but a
      // pre-backfill NULL may be filled in by a re-confirm from the new
      // funnel (zod already guarantees role/accountType consistency).
      if (input.accountType !== undefined && user.accountType === null) {
        const filled = await this.prisma.user.update({
          where: { id: userId },
          data: { accountType: input.accountType },
        });
        return this.reissueFor(filled, ctx);
      }
      return this.reissueFor(user, ctx);
    }

    const hasTalent =
      user.talentProfile !== null && user.talentProfile.deletedAt === null;
    const hasProducer =
      user.producerProfile !== null && user.producerProfile.deletedAt === null;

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

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        role: input.role as UserRole,
        roleConfirmedAt: user.roleConfirmedAt ?? new Date(),
        // The account type must follow the role — a TALENT→PRODUCER switch
        // cannot keep ADULT_TALENT. When an old client omits the field,
        // write NULL rather than let the previous role's value survive;
        // NULL keeps the "repairable later" semantics of the backfill and
        // the fill-on-reconfirm branch above.
        accountType: input.accountType ?? null,
      },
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
   * Returns whether the account was created by this call. The client uses
   * it (QA P-12/T-31): a "sign up" with a phone that already has an account
   * used to log the person into the old account and silently drop the name,
   * role and consent they had just typed.
   */
  private async findOrCreateUserByPhone(
    phone: string,
  ): Promise<{ user: User; created: boolean }> {
    const existing = await this.prisma.user.findUnique({ where: { phone } });
    if (existing) return { user: existing, created: false };
    try {
      const user = await this.prisma.user.create({
        data: { phone, role: "TALENT", locale: "ar" },
      });
      return { user, created: true };
    } catch (err) {
      // Two verifies raced on a brand-new phone: the loser reads the winner's row.
      if ((err as { code?: string }).code === "P2002") {
        const user = await this.prisma.user.findUniqueOrThrow({
          where: { phone },
        });
        return { user, created: false };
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
   * Signup-funnel side effects, in the same request as account creation.
   * Consent rows are append-only — a re-signup by an existing phone
   * records a fresh acceptance. fullName is set only when the account has
   * none: an existing user tapping "Sign up" must not have their legal
   * name silently overwritten by whatever they typed this time.
   */
  private async applySignup(
    user: User,
    signup: NonNullable<OtpVerifyInput["signup"]>,
  ): Promise<void> {
    await this.users.recordConsent(
      user.id,
      [
        { doc: "TERMS", version: signup.consent.termsVersion },
        { doc: "PRIVACY", version: signup.consent.privacyVersion },
      ],
      signup.consent.locale,
    );
    if (user.fullName === null) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { fullName: signup.fullName },
      });
    }
  }
}

function toTokenUser(user: User): TokenPair["user"] {
  return {
    id: user.id,
    role: user.role,
    roleConfirmed: user.roleConfirmedAt !== null,
    locale: user.locale,
  };
}
