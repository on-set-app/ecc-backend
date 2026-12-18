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
import {
  PERSONAL_CODE_HOLDER_WHERE,
  ReferralCodesService,
} from "./referral-codes.service";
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
  /**
   * null for an account still to be created (round-4 sign-up, checked
   * before its transaction opens): no per-user bucket, no redemption of its
   * own yet, and no personal code of its own.
   */
  readonly userId: string | null;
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
    const own =
      code !== null &&
      input.userId !== null &&
      code.ownerUserId === input.userId;
    const reason = own ? "NOT_FOUND" : lookupReason;
    if (reason || !code) {
      if (!required) return null;
      // An identical call may have just taken this user's seat (often the
      // last one): that is the idempotent success, not a refusal.
      if (input.userId && (await this.hasRedemption(input.userId))) {
        return null;
      }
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
      flagged: await this.isSelfReferral(code, deviceId),
      required,
    };
  }

  /**
   * Take the seat, inside the role write's transaction (the caller holds the
   * user's row lock). The redemption row goes in FIRST: its unique userId
   * makes a second identical call wait here and then fail P2002 (the caller
   * retries and finds this one), so a user never loses the last seat to
   * their own duplicate request. Then one conditional update re-checks the
   * code where it counts: ACTIVE, a seat left, not expired, and for a
   * personal code an owner who still holds it and is not suspended; the
   * global pause is re-read here too. A refusal throws REFERRAL_CODE_INVALID
   * with the current reason when the switch is on (rolling everything back)
   * and takes nothing when it is off. Returns whether it redeemed.
   */
  async redeemInTx(
    tx: Tx,
    userId: string,
    plan: RedemptionPlan,
  ): Promise<boolean> {
    const now = new Date();
    const existing = await tx.referralRedemption.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (existing) return true;
    const settings = await this.settings.get(tx);
    if (settings.referralsPaused) return this.lost(plan, "PAUSED", settings);

    const redemption = await tx.referralRedemption.create({
      data: {
        codeId: plan.codeId,
        userId,
        inviterUserId: plan.ownerUserId,
        deviceId: plan.deviceId,
        flagged: plan.flagged,
      },
      select: { id: true },
    });
    const { count } = await tx.referralCode.updateMany({
      where: {
        id: plan.codeId,
        status: "ACTIVE",
        usesCount: { lt: tx.referralCode.fields.maxUses },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        ...(plan.kind === "PERSONAL"
          ? {
              owner: {
                is: { ...PERSONAL_CODE_HOLDER_WHERE, suspendedAt: null },
              },
            }
          : {}),
      },
      data: { usesCount: { increment: 1 } },
    });
    if (count === 0) {
      const reason =
        (await this.codes.reasonById(plan.codeId, settings, now, tx)) ??
        "USED_UP";
      if (!plan.required) {
        await tx.referralRedemption.delete({ where: { id: redemption.id } });
      }
      return this.lost(plan, reason, settings);
    }
    await tx.user.update({
      where: { id: userId },
      data: { referredByUserId: plan.ownerUserId, referralCodeId: plan.codeId },
    });
    return true;
  }

  /** The seat was lost after the check: refuse (switch on) or take nothing. */
  private lost(
    plan: RedemptionPlan,
    reason: ReferralInvalidReason,
    settings: SignupConfig,
  ): false {
    if (plan.required) throw invalidError(reason, settings);
    return false;
  }

  /**
   * Give the seat back when the user leaves TALENT, inside the role write's
   * transaction (the caller holds the user's row lock, so this reads the
   * state a racing TALENT call left). Only for a user who never had a talent
   * profile (a soft-deleted one counts as had) and whose redemption never
   * qualified. Deleting by id first means two racing releases free one seat.
   */
  async releaseInTx(tx: Tx, userId: string): Promise<void> {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: {
        talentProfile: { select: { id: true } },
        referralRedemption: {
          select: { id: true, codeId: true, qualifiedAt: true },
        },
      },
    });
    const redemption = user?.referralRedemption;
    if (!user || user.talentProfile !== null || !redemption) return;
    if (redemption.qualifiedAt !== null) return;
    const { count } = await tx.referralRedemption.deleteMany({
      where: { id: redemption.id, qualifiedAt: null },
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

  private async hasRedemption(userId: string): Promise<boolean> {
    const row = await this.prisma.referralRedemption.findUnique({
      where: { userId },
      select: { id: true },
    });
    return row !== null;
  }

  /**
   * The install id is one the inviter used: one they opened Invite friends
   * from (ownerDeviceIds, from X-Device-Id on GET /v1/me/referrals) or the
   * one on their own redemption.
   */
  private async isSelfReferral(
    code: { ownerUserId: string | null; ownerDeviceIds: string[] },
    deviceId: string | null,
  ): Promise<boolean> {
    if (!code.ownerUserId || !deviceId) return false;
    if (code.ownerDeviceIds.includes(deviceId)) return true;
    const redemption = await this.prisma.referralRedemption.findFirst({
      where: { userId: code.ownerUserId, deviceId },
      select: { id: true },
    });
    return redemption !== null;
  }
}

/**
 * The role call's buckets of invalid lookups: per user (an existing one)
 * and per IP.
 */
function roleBuckets(input: RedemptionCandidate): string[] {
  const keys = input.userId
    ? [`${REFERRAL_RATE_LIMIT_SCOPES.ROLE_USER}:${input.userId}`]
    : [];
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

/** Row-lock the user for one role write (POST /auth/role), inside its transaction. */
export async function lockUserForRoleWrite(
  tx: Tx,
  userId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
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
