import { Injectable } from "@nestjs/common";

import { displayReferralCode, type ReferralCheckResult } from "@shared";

import { rateLimitIpKey } from "../../common/net/rate-limit-ip-key";
import { PrismaService } from "../../infra/prisma/prisma.service";
import {
  consumeAuthRateLimit,
  peekAuthRateLimit,
} from "../auth/auth-rate-limit";

import {
  REFERRAL_CHECK_INVALID_PER_HOUR,
  REFERRAL_RATE_LIMIT_SCOPES,
} from "./referral.constants";
import { inviterOf, ReferralCodesService } from "./referral-codes.service";
import { ReferralSettingsService } from "./referral-settings.service";

export interface ReferralCheckContext {
  readonly ip?: string;
  readonly deviceId?: string;
}

const TOO_MANY = "Too many invalid referral codes; try again later";

/**
 * GET /v1/referrals/:code (contract §3). Reserves nothing. Invalid answers
 * are counted per IP and per X-Device-Id in AuthRateLimit; a full bucket
 * refuses every check (valid or not) with the shared 429 until its hour ends,
 * so the endpoint cannot be used to walk the code space.
 */
@Injectable()
export class ReferralCheckService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: ReferralCodesService,
    private readonly settings: ReferralSettingsService,
  ) {}

  async check(
    raw: string,
    ctx: ReferralCheckContext = {},
  ): Promise<ReferralCheckResult> {
    const now = new Date();
    const keys = bucketKeys(ctx);
    for (const key of keys) {
      await peekAuthRateLimit(
        this.prisma,
        key,
        REFERRAL_CHECK_INVALID_PER_HOUR,
        now,
        TOO_MANY,
      );
    }

    const settings = await this.settings.get();
    const { code, reason } = await this.codes.lookup(raw, settings, now);

    if (reason || !code) {
      for (const key of keys) {
        await consumeAuthRateLimit(
          this.prisma,
          key,
          REFERRAL_CHECK_INVALID_PER_HOUR,
          now,
          TOO_MANY,
        );
      }
      const invalid = reason ?? "NOT_FOUND";
      return invalid === "PAUSED"
        ? {
            valid: false,
            reason: invalid,
            pausedMessage: settings.referralsPaused
              ? settings.referralsPausedMessage
              : null,
          }
        : { valid: false, reason: invalid };
    }

    const inviter = inviterOf(code);
    return {
      valid: true,
      code: code.code,
      displayCode: displayReferralCode(code.code),
      kind: code.kind,
      inviterFirstName: inviter.firstName,
      inviterPhotoUrl: inviter.photoUrl,
      partnerName: code.kind === "CAMPAIGN" ? code.partnerName : null,
    };
  }
}

function bucketKeys(ctx: ReferralCheckContext): string[] {
  const keys: string[] = [];
  if (ctx.ip) {
    keys.push(
      `${REFERRAL_RATE_LIMIT_SCOPES.CHECK_IP}:${rateLimitIpKey(ctx.ip)}`,
    );
  }
  if (ctx.deviceId) {
    keys.push(`${REFERRAL_RATE_LIMIT_SCOPES.CHECK_DEVICE}:${ctx.deviceId}`);
  }
  return keys;
}
