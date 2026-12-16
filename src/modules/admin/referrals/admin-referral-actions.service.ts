import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  REFERRAL_ADMIN_MAX_USES_MAX,
  REFERRAL_ADMIN_REVOKE_SUSPEND_MAX,
  type AdminReferralCode,
  type AdminRevokeReferralCodeInput,
  type AdminSeatGrantInput,
} from "@shared";

import {
  NotFoundError,
  ValidationError,
} from "../../../common/errors/app-error";
import { SuspensionInvalidTransitionError } from "../../../common/errors/domain-errors";
import {
  AuditService,
  type AuditRequestContext,
} from "../../../infra/audit/audit.service";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { backfillPersonalReferralCodes } from "../../referral/referral-backfill";
import {
  PERSONAL_CODE_HOLDER_WHERE,
  ReferralCodesService,
} from "../../referral/referral-codes.service";
import { AdminUsersService } from "../users/admin-users.service";

import { AdminReferralCodesService } from "./admin-referral-codes.service";

const SUBJECT_USER = "user";

export interface RevokeOutcome {
  readonly code: AdminReferralCode;
  /** Users this call suspended. */
  readonly suspended: number;
  /** Joiners still to suspend; call revoke again to continue. */
  readonly remaining: number;
}

/** A joiner the suspension flow would act on: not suspended, not an admin. */
const SUSPENDABLE_JOINER = {
  suspendedAt: null,
  role: { not: "ADMIN" },
} as const satisfies Prisma.UserWhereInput;

/** Revoke (with optional suspension) and seat grants (contract §7). */
@Injectable()
export class AdminReferralActionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: AdminReferralCodesService,
    private readonly personalCodes: ReferralCodesService,
    private readonly users: AdminUsersService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Status REVOKED; with suspendUsers, the users who joined through the
   * code go through the existing suspension flow (the same conditional
   * write, session invalidation and refusal of admins), oldest first, at
   * most `limit` per call so the request stays short. Each suspension's
   * `admin.user_suspend` audit row is written right after it, so a failure
   * part-way loses no record. Already-suspended users and admins are
   * skipped; calling again on the REVOKED code continues with the rest.
   */
  async revoke(
    codeId: string,
    adminUserId: string,
    input: AdminRevokeReferralCodeInput,
    ctx: AuditRequestContext,
    limit: number = REFERRAL_ADMIN_REVOKE_SUSPEND_MAX,
  ): Promise<RevokeOutcome> {
    const found = await this.prisma.referralCode.findUnique({
      where: { id: codeId },
      select: { id: true },
    });
    if (!found) throw new NotFoundError("Referral code not found");
    await this.prisma.referralCode.update({
      where: { id: codeId },
      data: { status: "REVOKED" },
    });

    let suspended = 0;
    let remaining = 0;
    if (input.suspendUsers) {
      const joined = await this.prisma.referralRedemption.findMany({
        where: { codeId, user: SUSPENDABLE_JOINER },
        select: { userId: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: limit,
      });
      for (const { userId } of joined) {
        if (await this.suspendJoiner(userId, codeId, adminUserId, input, ctx)) {
          suspended += 1;
        }
      }
      remaining = await this.prisma.referralRedemption.count({
        where: { codeId, user: SUSPENDABLE_JOINER },
      });
    }
    return { code: await this.codes.get(codeId), suspended, remaining };
  }

  /** One joiner through the suspension flow, audited at once; false if skipped. */
  private async suspendJoiner(
    userId: string,
    codeId: string,
    adminUserId: string,
    input: AdminRevokeReferralCodeInput,
    ctx: AuditRequestContext,
  ): Promise<boolean> {
    try {
      await this.users.suspend(userId, adminUserId, { reason: input.reason });
    } catch (err) {
      if (
        err instanceof SuspensionInvalidTransitionError ||
        err instanceof NotFoundError
      ) {
        return false;
      }
      throw err;
    }
    // The same audit row the suspend endpoint writes.
    await this.audit.log(
      adminUserId,
      "admin.user_suspend",
      SUBJECT_USER,
      userId,
      { reason: input.reason, referralCodeId: codeId },
      ctx,
    );
    return true;
  }

  /**
   * Extra seats on personal codes: one talent (their code is created if
   * missing) or every talent (missing codes are backfilled first). Admin
   * grants are not bound by the 20-seat cap on earned seats; maxUses stays
   * within REFERRAL_ADMIN_MAX_USES_MAX.
   */
  async grantSeats(input: AdminSeatGrantInput): Promise<number> {
    const ceiling = REFERRAL_ADMIN_MAX_USES_MAX - input.seats;
    if (input.userId !== undefined) {
      const user = await this.prisma.user.findUnique({
        where: { id: input.userId },
        select: { id: true },
      });
      if (!user) throw new NotFoundError("User not found");
      // Null for anyone who may not hold a personal code (no live adult
      // talent profile).
      const code = await this.personalCodes.ensurePersonalCode(input.userId);
      if (!code) {
        throw new ValidationError(
          "Validation failed",
          "Seats go to an adult talent with a live talent profile.",
        );
      }
      const { count } = await this.prisma.referralCode.updateMany({
        where: { id: code.id, maxUses: { lte: ceiling } },
        data: { maxUses: { increment: input.seats } },
      });
      if (count === 0) {
        throw new ValidationError(
          "Validation failed",
          `This code would go over ${REFERRAL_ADMIN_MAX_USES_MAX} seats.`,
        );
      }
      return count;
    }

    // Missing codes are created in batches (createMany), then one statement
    // grants every live adult talent's code: no per-talent round trips.
    await backfillPersonalReferralCodes(this.prisma);
    const { count } = await this.prisma.referralCode.updateMany({
      where: {
        kind: "PERSONAL",
        maxUses: { lte: ceiling },
        owner: { is: PERSONAL_CODE_HOLDER_WHERE },
      },
      data: { maxUses: { increment: input.seats } },
    });
    return count;
  }
}
