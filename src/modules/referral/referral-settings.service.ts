import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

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

const StoredSignupConfig = SignupConfig.partial();

/**
 * The sign-up switch, stored as one AppSetting row (key "referrals"). A
 * missing row, or a stored value that no longer parses, reads as the
 * defaults key by key: a broken row can only ever switch the gate OFF.
 */
@Injectable()
export class ReferralSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async get(db: Db = this.prisma): Promise<SignupConfig> {
    const row = await db.appSetting.findUnique({
      where: { key: APP_SETTING_KEYS.REFERRALS },
    });
    const parsed = StoredSignupConfig.safeParse(row?.value ?? {});
    return {
      ...SIGNUP_CONFIG_DEFAULTS,
      ...(parsed.success ? parsed.data : {}),
    };
  }

  /** Partial update; returns the whole new object. */
  async update(
    input: UpdateSignupConfigInput,
    adminUserId: string,
  ): Promise<SignupConfig> {
    return this.prisma.$transaction(async (tx) => {
      // Serialise concurrent admin edits so neither overwrites the other's key.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${APP_SETTING_KEYS.REFERRALS}))`;
      const next: SignupConfig = { ...(await this.get(tx)), ...input };
      await tx.appSetting.upsert({
        where: { key: APP_SETTING_KEYS.REFERRALS },
        create: {
          key: APP_SETTING_KEYS.REFERRALS,
          value: next as unknown as Prisma.InputJsonValue,
          updatedBy: adminUserId,
        },
        update: {
          value: next as unknown as Prisma.InputJsonValue,
          updatedBy: adminUserId,
        },
      });
      return next;
    });
  }
}
