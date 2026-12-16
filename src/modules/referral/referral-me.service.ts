import { Injectable } from "@nestjs/common";

import {
  displayReferralCode,
  REFERRAL_INVITEES_MAX,
  referralLink,
  type MyReferrals,
} from "@shared";

import { ForbiddenError } from "../../common/errors/app-error";
import { PrismaService } from "../../infra/prisma/prisma.service";

import { ReferralCodesService } from "./referral-codes.service";
import { firstNameOf, inviteeStatus, seatsOf } from "./referral-rules";

/**
 * GET /v1/me/referrals (contract §5). Only a talent with a live, adult
 * talent profile has a personal code; anyone else (a fresh TALENT sign-up
 * with no profile, a deleted profile, a minor) gets 403 FORBIDDEN and no
 * code is made.
 */
@Injectable()
export class ReferralMeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: ReferralCodesService,
  ) {}

  async forTalent(userId: string, deviceId?: string): Promise<MyReferrals> {
    const code = await this.codes.ensurePersonalCode(userId);
    if (!code) {
      throw new ForbiddenError(
        "Forbidden",
        "Invite friends opens once your talent profile is set up.",
      );
    }
    // The app's install id (X-Device-Id): a sign-up from it is flagged.
    if (deviceId) await this.codes.recordOwnerDevice(code.id, deviceId);
    const [profile, qualifiedCount, redemptions] = await Promise.all([
      this.prisma.talentProfile.findUnique({
        where: { userId },
        select: { foundingTalentAt: true },
      }),
      this.prisma.referralRedemption.count({
        where: { codeId: code.id, qualifiedAt: { not: null } },
      }),
      this.prisma.referralRedemption.findMany({
        where: { codeId: code.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: REFERRAL_INVITEES_MAX,
        select: {
          createdAt: true,
          qualifiedAt: true,
          user: {
            select: {
              id: true,
              fullName: true,
              talentProfile: {
                select: {
                  displayName: true,
                  deletedAt: true,
                  mediaAssets: {
                    where: { isPrimary: true, kind: "IMAGE", deletedAt: null },
                    select: { url: true },
                    take: 1,
                  },
                },
              },
            },
          },
        },
      }),
    ]);

    return {
      code: code.code,
      displayCode: displayReferralCode(code.code),
      link: referralLink(code.code),
      status: code.status,
      ...seatsOf(code),
      qualifiedCount,
      foundingTalent: profile?.foundingTalentAt != null,
      invitees: redemptions.map((r) => {
        const live =
          r.user.talentProfile && r.user.talentProfile.deletedAt === null
            ? r.user.talentProfile
            : null;
        return {
          id: r.user.id,
          firstName: firstNameOf(live?.displayName, r.user.fullName),
          photoUrl: live?.mediaAssets[0]?.url ?? null,
          joinedAt: r.createdAt.toISOString(),
          status: inviteeStatus({
            qualifiedAt: r.qualifiedAt,
            hasLiveTalentProfile: live !== null,
          }),
        };
      }),
    };
  }
}
