import { Injectable } from "@nestjs/common";

import {
  REFERRAL_ADMIN_MAX_USES_MAX,
  type AdminReferralCode,
  type AdminRevokeReferralCodeInput,
  type AdminSeatGrantInput,
} from "@shared";

import {
  NotFoundError,
  ValidationError,
} from "../../../common/errors/app-error";
import { SuspensionInvalidTransitionError } from "../../../common/errors/domain-errors";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { backfillPersonalReferralCodes } from "../../referral/referral-backfill";
import {
  PERSONAL_CODE_HOLDER_WHERE,
  ReferralCodesService,
} from "../../referral/referral-codes.service";
import { AdminUsersService } from "../users/admin-users.service";

import { AdminReferralCodesService } from "./admin-referral-codes.service";

export interface RevokeOutcome {
  readonly code: AdminReferralCode;
  /** Users this call suspended, for one audit row each. */
  readonly suspendedUserIds: readonly string[];
}

/** Revoke (with optional suspension) and seat grants (contract §7). */
@Injectable()
export class AdminReferralActionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: AdminReferralCodesService,
    private readonly personalCodes: ReferralCodesService,
    private readonly users: AdminUsersService,
  ) {}

  /**
   * Status REVOKED; with suspendUsers, every user who joined through the
   * code goes through the existing suspension flow (the same conditional
   * write, session invalidation and refusal of admins). Already-suspended
   * users and admins are skipped, not failed, so a retry finishes the job.
   */
  async revoke(
    codeId: string,
    adminUserId: string,
    input: AdminRevokeReferralCodeInput,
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

    const suspendedUserIds: string[] = [];
    if (input.suspendUsers) {
      const joined = await this.prisma.referralRedemption.findMany({
        where: { codeId },
        select: { userId: true },
        orderBy: { createdAt: "asc" },
      });
      for (const { userId } of joined) {
        try {
          await this.users.suspend(userId, adminUserId, {
            reason: input.reason,
          });
          suspendedUserIds.push(userId);
        } catch (err) {
          if (
            err instanceof SuspensionInvalidTransitionError ||
            err instanceof NotFoundError
          ) {
            continue;
          }
          throw err;
        }
      }
    }
    return { code: await this.codes.get(codeId), suspendedUserIds };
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
