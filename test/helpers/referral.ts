import type { Prisma, PrismaClient, User } from "@prisma/client";

import {
  APP_SETTING_KEYS,
  REFERRAL_PERSONAL_SEATS_DEFAULT,
  type SignupConfig,
} from "@shared";

import { TokenService } from "../../src/modules/auth/tokens/token.service";
import type { TestApp } from "./test-app";

// =============================================================================
// Shared setup for the referral program integration suites. Every row a
// suite makes has an email under its own prefix, so sweep() removes exactly
// its rows; the AppSetting switch is always put back to "no row" (defaults),
// because the other suites share this database and expect the switch off.
// =============================================================================

export const TALENT_PROFILE_BODY = {
  displayName: "Referral Talent",
  dob: "1995-05-05T00:00:00.000Z",
  gender: "FEMALE",
  governorate: "Cairo",
  categories: ["ACTOR"],
} as const;

export class ReferralFixtures {
  private seq = 0;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly ctx: TestApp,
    readonly prefix: string,
  ) {}

  email(): string {
    this.seq += 1;
    return `${this.prefix}${this.seq}@example.test`;
  }

  /** A row as otp/verify leaves it: TALENT by default, unconfirmed, no profile. */
  async newSignup(
    overrides: Partial<Prisma.UserCreateInput> = {},
  ): Promise<User> {
    return this.prisma.user.create({
      data: {
        email: this.email(),
        role: "TALENT",
        fullName: "New Talent",
        ...overrides,
      },
    });
  }

  /** A finished talent with a live profile (profile fields overridable). */
  async talent(
    displayName = "Mona Hassan",
    profile: Partial<Prisma.TalentProfileCreateWithoutUserInput> = {},
  ): Promise<User> {
    return this.prisma.user.create({
      data: {
        email: this.email(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        fullName: displayName,
        talentProfile: {
          create: {
            displayName,
            gender: "FEMALE",
            dob: new Date("1993-01-01"),
            city: "Cairo",
            governorate: "Cairo",
            categories: ["ACTOR"],
            languages: [],
            dialects: [],
            skills: [],
            ...profile,
          },
        },
      },
    });
  }

  /** A personal code for `ownerId`, with explicit numbers. */
  async personalCode(
    ownerId: string,
    code: string,
    over: Partial<Prisma.ReferralCodeUncheckedCreateInput> = {},
  ) {
    return this.prisma.referralCode.create({
      data: {
        code,
        kind: "PERSONAL",
        ownerUserId: ownerId,
        maxUses: REFERRAL_PERSONAL_SEATS_DEFAULT,
        ...over,
      },
    });
  }

  async bearer(user: Pick<User, "id" | "role">): Promise<string> {
    const pair = await this.ctx.app
      .get(TokenService)
      .issuePair({ userId: user.id, role: user.role });
    return `Bearer ${pair.accessToken}`;
  }

  /**
   * Store the switch as the admin PUT would: turning talentReferralRequired
   * on records now as talentReferralRequiredSince unless the test gives one.
   */
  async setSwitch(
    config: Partial<SignupConfig> & {
      talentReferralRequiredSince?: string | null;
    },
  ): Promise<void> {
    const value = {
      talentReferralRequired: false,
      referralsPaused: false,
      referralsPausedMessage: null,
      talentReferralRequiredSince: config.talentReferralRequired
        ? new Date().toISOString()
        : null,
      ...config,
    };
    await this.prisma.appSetting.upsert({
      where: { key: APP_SETTING_KEYS.REFERRALS },
      create: { key: APP_SETTING_KEYS.REFERRALS, value },
      update: { value },
    });
  }

  async resetSwitch(): Promise<void> {
    await this.prisma.appSetting.deleteMany({
      where: { key: APP_SETTING_KEYS.REFERRALS },
    });
  }

  /** Remove every row this suite made, and its codes and rate-limit buckets. */
  async sweep(extraCodes: readonly string[] = []): Promise<void> {
    const users = { email: { startsWith: this.prefix } };
    await this.resetSwitch();
    await this.prisma.referralRedemption.deleteMany({ where: { user: users } });
    await this.prisma.referralCode.deleteMany({
      where: { OR: [{ owner: users }, { code: { in: [...extraCodes] } }] },
    });
    await this.prisma.notification.deleteMany({ where: { user: users } });
    await this.prisma.refreshToken.deleteMany({ where: { user: users } });
    await this.prisma.auditLog.deleteMany({ where: { actor: users } });
    await this.prisma.user.deleteMany({ where: users });
    await this.prisma.authRateLimit.deleteMany({
      where: { key: { startsWith: "referral-check:" } },
    });
  }
}
