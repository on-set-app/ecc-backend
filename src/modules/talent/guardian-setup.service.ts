import { Injectable } from "@nestjs/common";
import type { TalentProfile } from "@prisma/client";

import type { GuardianSetupInput } from "@shared";

import { redactContactDetails } from "../../common/anti-leakage/anti-leakage";
import {
  GuardianAccountRequiredError,
  GuardianSetupRequiredError,
  TalentProfileExistsError,
} from "../../common/errors/domain-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { isGuardianAccount } from "../auth/session-user";
import { consentWrite } from "../consent/consent-write";
import { GuardianMinors } from "../guardian/guardian-minors";

import { computeCompleteness } from "./helpers/completeness";
import { TalentRepository } from "./talent.repository";

// =============================================================================
// UX phase B7: guardian setup (POST /v1/talents/me/guardian-setup).
// -----------------------------------------------------------------------------
// A guardian account holds exactly one profile, its child's, made here: the
// child's basics, the guardian's name, isMinor, guardianSetupAt (what marks
// the profile guardian-managed), consent PENDING until the guardian's own ID
// verification is approved, and the guardian consent tick. Once only; the same
// setup again answers the profile it made, anything else is a conflict. The
// switch is checked by the route's guard before the body is read.
// =============================================================================

@Injectable()
export class GuardianSetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: TalentRepository,
    private readonly guardianMinors: GuardianMinors,
  ) {}

  async setup(
    userId: string,
    input: GuardianSetupInput,
  ): Promise<{ profile: TalentProfile; created: boolean }> {
    if (!(await this.isGuardian(userId))) {
      throw new GuardianAccountRequiredError(
        "Guardian account required",
        "Only a parent or guardian account sets up a child's profile.",
      );
    }
    const guardianName = redactContactDetails(input.guardianName);
    const displayName = redactContactDetails(input.displayName);
    const dob = new Date(input.dob);
    const result = await this.repo.createGuardianManaged(
      userId,
      {
        displayName,
        dob,
        gender: input.gender,
        // NOT NULL; the guardian adds the rest with PATCH /v1/talents/me.
        city: "",
        governorate: input.governorate,
        categories: [],
        isMinor: true,
        guardianName,
        guardianSetupAt: new Date(),
        guardianConsentStatus: "PENDING",
        completeness: computeCompleteness({ displayName }, []).score,
      },
      consentWrite(userId, input.consents),
    );
    if (result.created) return result;
    const same =
      result.profile.guardianSetupAt !== null &&
      result.profile.guardianName === guardianName &&
      result.profile.displayName === displayName &&
      result.profile.dob.getTime() === dob.getTime() &&
      result.profile.gender === input.gender &&
      result.profile.governorate === input.governorate;
    if (!same) {
      throw new TalentProfileExistsError(
        "Talent profile already exists for this user",
      );
    }
    return result;
  }

  /**
   * POST /v1/talents/me, switch on: a guardian account's profile is made by
   * guardian setup. Only refuses while there is none, so a second create
   * keeps its TALENT_PROFILE_EXISTS answer. Switch off, nothing changes.
   */
  async assertNotPendingGuardian(userId: string): Promise<void> {
    if (!this.guardianMinors.isOn()) return;
    if (!(await this.isGuardian(userId))) return;
    if (await this.repo.findByUserId(userId)) return;
    throw new GuardianSetupRequiredError(
      "Guardian setup required",
      "A parent or guardian account sets up its child's profile with guardian setup.",
    );
  }

  /**
   * B7 review: with the account's profile (deleted or not), so a legacy
   * minor's own KID_TALENT account is not taken for a guardian's
   * (session-user.ts isGuardianAccount).
   */
  private async isGuardian(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        role: true,
        accountType: true,
        talentProfile: { select: { guardianSetupAt: true } },
      },
    });
    return isGuardianAccount(user, user.talentProfile ?? null);
  }
}
