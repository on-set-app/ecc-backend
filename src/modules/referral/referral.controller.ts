import { Controller, Get, Header, Ip, Param, Req } from "@nestjs/common";
import type { Request } from "express";

import {
  DEVICE_ID_HEADER,
  REFERRAL_DEVICE_ID_MAX_LENGTH,
  SIGNUP_CONFIG_CACHE_SECONDS,
  type MyReferrals,
  type ReferralCheckResult,
  type SignupConfig,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";

import { ReferralCheckService } from "./referral-check.service";
import { ReferralMeService } from "./referral-me.service";
import { ReferralSettingsService } from "./referral-settings.service";

// =============================================================================
// Talent referral program — the app's doors (docs/referral/CONTRACT.md).
//   GET /v1/public/signup-config  §2, anonymous, cacheable 60 s
//   GET /v1/referrals/:code       §3, anonymous, reserves nothing
//   GET /v1/me/referrals          §5, adult talent with a live profile only;
//                                 makes the personal code, records X-Device-Id
// =============================================================================

@RoleScope("PUBLIC")
@Controller({ path: "public", version: "1" })
export class SignupConfigController {
  constructor(private readonly settings: ReferralSettingsService) {}

  @Public()
  @Get("signup-config")
  @Header("Cache-Control", `public, max-age=${SIGNUP_CONFIG_CACHE_SECONDS}`)
  async signupConfig(): Promise<SignupConfig> {
    return this.settings.get();
  }
}

@RoleScope("PUBLIC")
@Controller({ path: "referrals", version: "1" })
export class ReferralCheckController {
  constructor(private readonly checks: ReferralCheckService) {}

  @Public()
  @Get(":code")
  @Header("Cache-Control", "no-store")
  async check(
    @Param("code") code: string,
    @Ip() ip: string,
    @Req() req: Request,
  ): Promise<ReferralCheckResult> {
    return this.checks.check(code, { ip, deviceId: deviceIdOf(req) });
  }
}

@RoleScope("TALENT")
@Controller({ path: "me", version: "1" })
export class MyReferralsController {
  constructor(private readonly me: ReferralMeService) {}

  @Get("referrals")
  @Roles("TALENT")
  async mine(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<MyReferrals> {
    return this.me.forTalent(user.userId, deviceIdOf(req));
  }
}

/** The app's install id (X-Device-Id), trimmed and capped; undefined if absent. */
function deviceIdOf(req: Request): string | undefined {
  const device = req.header(DEVICE_ID_HEADER)?.trim();
  return device ? device.slice(0, REFERRAL_DEVICE_ID_MAX_LENGTH) : undefined;
}
