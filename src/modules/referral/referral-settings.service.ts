import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import { z } from "zod";

import {
  APP_SETTING_KEYS,
  SignupConfig,
  type UpdateSignupConfigInput,
} from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";

type Db = PrismaService | Prisma.TransactionClient;

/** The switch stays off until the owner turns it on (contract §2). */
export const SIGNUP_CONFIG_DEFAULTS: SignupConfig = {
  talentReferralRequired: false,
  referralsPaused: false,
  referralsPausedMessage: null,
};

/**
 * The switch plus what only the backend reads: when talentReferralRequired
 * was last turned on (null while it is off). The gates apply only to
 * accounts confirmed from then on (referralRequiredFor), so accounts
 * confirmed earlier are never stranded. Never sent on the wire.
 */
export interface ReferralSettings extends SignupConfig {
  readonly talentReferralRequiredSince: Date | null;
}

const StoredReferralSettings = SignupConfig.extend({
  talentReferralRequiredSince: z.string().datetime().nullable(),
}).partial();

/**
 * The sign-up switch, stored as one AppSetting row (key "referrals"). A
 * missing row, or a stored value that no longer parses, reads as the
 * defaults key by key: a broken row can only ever switch the gate OFF.
 */
@Injectable()
export class ReferralSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The public §2 object (GET /v1/public/signup-config, admin GET). */
  async get(db: Db = this.prisma): Promise<SignupConfig> {
    const { talentReferralRequiredSince: _since, ...config } =
      await this.load(db);
    return config;
  }

  /** The switch with its internal start time. */
  async load(db: Db = this.prisma): Promise<ReferralSettings> {
    const row = await db.appSetting.findUnique({
      where: { key: APP_SETTING_KEYS.REFERRALS },
    });
    const parsed = StoredReferralSettings.safeParse(row?.value ?? {});
    const { talentReferralRequiredSince: since, ...config } = parsed.success
      ? parsed.data
      : {};
    return {
      ...SIGNUP_CONFIG_DEFAULTS,
      ...config,
      talentReferralRequiredSince: since ? new Date(since) : null,
    };
  }

  /**
   * Partial update; returns the whole new public object. Turning
   * talentReferralRequired on records now as its start; it is kept while
   * the switch stays on and cleared when it goes off.
   */
  async update(
    input: UpdateSignupConfigInput,
    adminUserId: string,
  ): Promise<SignupConfig> {
    return this.prisma.$transaction(async (tx) => {
      // Serialise concurrent admin edits so neither overwrites the other's key.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${APP_SETTING_KEYS.REFERRALS}))`;
      const current = await this.load(tx);
      const { talentReferralRequiredSince: before, ...config } = current;
      const next: SignupConfig = { ...config, ...input };
      const since = !next.talentReferralRequired
        ? null
        : current.talentReferralRequired && before
          ? before
          : new Date();
      const value = {
        ...next,
        talentReferralRequiredSince: since?.toISOString() ?? null,
      } as unknown as Prisma.InputJsonValue;
      await tx.appSetting.upsert({
        where: { key: APP_SETTING_KEYS.REFERRALS },
        create: {
          key: APP_SETTING_KEYS.REFERRALS,
          value,
          updatedBy: adminUserId,
        },
        update: { value, updatedBy: adminUserId },
      });
      return next;
    });
  }
}
