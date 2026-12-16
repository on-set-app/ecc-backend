import { Injectable } from "@nestjs/common";
import type { Prisma, ReferralCodeKind } from "@prisma/client";

import {
  isDisposableEmail,
  type ReferralInvalidReason,
  type SignupConfig,
} from "@shared";

import {
  EmailNotAllowedError,
  ReferralCodeInvalidError,
  ReferralCodeRequiredError,
} from "../../common/errors/domain-errors";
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
import { ReferralCodesService } from "./referral-codes.service";
import { referralRequiredFor } from "./referral-rules";
import { ReferralSettingsService } from "./referral-settings.service";

type Tx = Prisma.TransactionClient;

/** A code that passed every check and may take a seat in the role write. */
export interface RedemptionPlan {
  readonly codeId: string;
  readonly kind: ReferralCodeKind;
  readonly ownerUserId: string | null;
  readonly deviceId: string | null;
  readonly flagged: boolean;
  /** The switch was on: a lost seat race fails the request. */
  readonly required: boolean;
}

export interface RedemptionCandidate {
  readonly userId: string;
  readonly email: string | null;
  /**
   * When the user's TALENT role was confirmed; null when they are not a
   * confirmed TALENT yet. A talent confirmed before the switch went on is
   * never asked for a code (referralRequiredFor).
   */
  readonly talentConfirmedAt: Date | null;
  readonly referralCode?: string;
  readonly deviceId?: string;
  /** The caller's IP, for the per-IP bucket of invalid lookups. */
  readonly ip?: string;
}

const USED_UP_DETAIL = "This invite was just used up";
const TOO_MANY = "Too many invalid referral codes; try again later";

/**
 * Taking and releasing a seat (contract §4). The role write in AuthService
 * calls prepare() before its transaction (every refusal happens there, with
 * nothing written) and redeemInTx() / releaseInTx() inside it, so the seat,
 * the redemption row, the User link and the role commit together.
 */
@Injectable()
export class ReferralRedemptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: ReferralCodesService,
    private readonly settings: ReferralSettingsService,
  ) {}

  /**
   * For a talent with no talent profile and no redemption yet. Switch on: no
   * code → REFERRAL_CODE_REQUIRED, disposable email → EMAIL_NOT_ALLOWED, a
   * code that cannot be used → REFERRAL_CODE_INVALID { reason }. Switch off:
   * a missing or unusable code is ignored (null) and the role is set as
   * before; a usable one still takes its seat.
   */
  async prepare(input: RedemptionCandidate): Promise<RedemptionPlan | null> {
    const settings = await this.settings.load();
    const required = referralRequiredFor(settings, input.talentConfirmedAt);
    const raw = input.referralCode?.trim() ?? "";
    if (!raw) {
      if (required) throw requiredError();
      return null;
    }
    if (required && input.email && isDisposableEmail(input.email)) {
      throw new EmailNotAllowedError(
        "Email not allowed",
        "Sign up with a permanent email address.",
      );
    }

    const now = new Date();
    // Only a refusal tells the caller anything about a code, so the limit
    // applies while the switch can refuse (required).
    const buckets = required ? roleBuckets(input) : [];
    for (const key of buckets) {
      await peekAuthRateLimit(
        this.prisma,
        key,
        REFERRAL_CHECK_INVALID_PER_HOUR,
        now,
        TOO_MANY,
      );
    }
    const { code, reason: lookupReason } = await this.codes.lookup(
      raw,
      settings,
      now,
    );
    // Your own personal code reads as not found, not as "yours".
    const reason =
      code && code.ownerUserId === input.userId ? "NOT_FOUND" : lookupReason;
    if (reason || !code) {
      if (!required) return null;
      for (const key of buckets) {
        await consumeAuthRateLimit(
          this.prisma,
          key,
          REFERRAL_CHECK_INVALID_PER_HOUR,
          now,
          TOO_MANY,
        );
      }
      throw invalidError(reason ?? "NOT_FOUND", settings);
    }

    const deviceId = input.deviceId?.trim() || null;
    return {
      codeId: code.id,
      kind: code.kind,
      ownerUserId: code.kind === "PERSONAL" ? code.ownerUserId : null,
      deviceId,
      flagged: await this.isSelfReferral(code.ownerUserId, deviceId),
      required,
    };
  }

  /**
   * Take the seat: one conditional update (ACTIVE, a seat left, not expired),
   * then the redemption row and the User link. Losing the race for the last
   * seat throws USED_UP when the switch is on (rolling the role write back
   * with it) and takes nothing when it is off. Returns whether it redeemed.
   * A second redemption for the same user fails the unique index (P2002);
   * the caller retries and finds the first.
   */
  async redeemInTx(
    tx: Tx,
    userId: string,
    plan: RedemptionPlan,
  ): Promise<boolean> {
    const now = new Date();
    const { count } = await tx.referralCode.updateMany({
      where: {
        id: plan.codeId,
        status: "ACTIVE",
        usesCount: { lt: tx.referralCode.fields.maxUses },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      data: { usesCount: { increment: 1 } },
    });
    if (count === 0) {
      if (plan.required) {
        throw new ReferralCodeInvalidError(
          "Referral code invalid",
          USED_UP_DETAIL,
          { reason: "USED_UP" },
        );
      }
      return false;
    }
    await tx.referralRedemption.create({
      data: {
        codeId: plan.codeId,
        userId,
        inviterUserId: plan.ownerUserId,
        deviceId: plan.deviceId,
        flagged: plan.flagged,
      },
    });
    await tx.user.update({
      where: { id: userId },
      data: { referredByUserId: plan.ownerUserId, referralCodeId: plan.codeId },
    });
    return true;
  }

  /**
   * Give the seat back: the user left TALENT before making a talent profile.
   * Deleting by id first means two racing releases free one seat, not two.
   */
  async releaseInTx(tx: Tx, userId: string): Promise<void> {
    const redemption = await tx.referralRedemption.findUnique({
      where: { userId },
    });
    if (!redemption) return;
    const { count } = await tx.referralRedemption.deleteMany({
      where: { id: redemption.id },
    });
    if (count === 0) return;
    await tx.referralCode.updateMany({
      where: { id: redemption.codeId, usesCount: { gt: 0 } },
      data: { usesCount: { decrement: 1 } },
    });
    await tx.user.update({
      where: { id: userId },
      data: { referredByUserId: null, referralCodeId: null },
    });
  }

  /**
   * POST /talents/me safety net: with the switch on, a user whose role was
   * confirmed while it was on (or not yet) and who has no redemption cannot
   * create a talent profile. Accounts confirmed before the switch went on,
   * and users who already have a talent profile, are never refused here.
   */
  async assertMayCreateTalentProfile(userId: string): Promise<void> {
    const settings = await this.settings.load();
    if (!settings.talentReferralRequired) return;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        roleConfirmedAt: true,
        talentProfile: { select: { id: true } },
        referralRedemption: { select: { id: true } },
      },
    });
    // A user who already has a profile row gets the create path's own answer.
    if (!user || user.talentProfile || user.referralRedemption) return;
    if (!referralRequiredFor(settings, user.roleConfirmedAt)) return;
    throw requiredError();
  }

  /** The device id is one the inviter used: their push devices or their own redemption. */
  private async isSelfReferral(
    ownerUserId: string | null,
    deviceId: string | null,
  ): Promise<boolean> {
    if (!ownerUserId || !deviceId) return false;
    const [device, redemption] = await Promise.all([
      this.prisma.deviceToken.findFirst({
        where: { userId: ownerUserId, token: deviceId },
        select: { id: true },
      }),
      this.prisma.referralRedemption.findFirst({
        where: { userId: ownerUserId, deviceId },
        select: { id: true },
      }),
    ]);
    return device !== null || redemption !== null;
  }
}

/** The role call's buckets of invalid lookups: per user and per IP. */
function roleBuckets(input: RedemptionCandidate): string[] {
  const keys = [`${REFERRAL_RATE_LIMIT_SCOPES.ROLE_USER}:${input.userId}`];
  if (input.ip) {
    keys.push(
      `${REFERRAL_RATE_LIMIT_SCOPES.ROLE_IP}:${rateLimitIpKey(input.ip)}`,
    );
  }
  return keys;
}

function requiredError(): ReferralCodeRequiredError {
  return new ReferralCodeRequiredError(
    "Referral code required",
    "Talent sign-up needs a referral code.",
  );
}

function invalidError(
  reason: ReferralInvalidReason,
  settings: SignupConfig,
): ReferralCodeInvalidError {
  const details: Record<string, unknown> = { reason };
  if (reason === "PAUSED") {
    details.pausedMessage = settings.referralsPaused
      ? settings.referralsPausedMessage
      : null;
  }
  return new ReferralCodeInvalidError(
    "Referral code invalid",
    reason === "USED_UP"
      ? USED_UP_DETAIL
      : `This referral code cannot be used (${reason}).`,
    details,
  );
}
