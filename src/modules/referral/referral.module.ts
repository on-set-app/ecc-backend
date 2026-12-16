import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import {
  MyReferralsController,
  ReferralCheckController,
  SignupConfigController,
} from "./referral.controller";
import { ReferralCheckService } from "./referral-check.service";
import { ReferralCodesService } from "./referral-codes.service";
import { ReferralMeService } from "./referral-me.service";
import { ReferralRedemptionService } from "./referral-redemption.service";
import { ReferralSettingsService } from "./referral-settings.service";

/**
 * Talent referral program. Depends on Prisma only, so AuthModule,
 * TalentModule, VerificationModule and AdminModule can all import it.
 */
@Module({
  imports: [PrismaModule],
  controllers: [
    SignupConfigController,
    ReferralCheckController,
    MyReferralsController,
  ],
  providers: [
    ReferralSettingsService,
    ReferralCodesService,
    ReferralCheckService,
    ReferralRedemptionService,
    ReferralMeService,
  ],
  exports: [
    ReferralSettingsService,
    ReferralCodesService,
    ReferralRedemptionService,
  ],
})
export class ReferralModule {}
