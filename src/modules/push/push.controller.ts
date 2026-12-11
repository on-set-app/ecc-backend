import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  Post,
} from "@nestjs/common";

import {
  RegisterDeviceInput as RegisterDeviceInputSchema,
  type RegisterDeviceInput,
  type RegisterDeviceResult,
  type RevokeDeviceResult,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { DeviceTokenRepository } from "./device-token.repository";

// =============================================================================
// PushController — Sprint 7 device token registration.
// -----------------------------------------------------------------------------
// Routes:
//   POST   /v1/me/devices             — register or refresh a token
//   DELETE /v1/me/devices/:token      — revoke (sign-out + permission revoked)
//
// Both routes auth as the current user; tokens are scoped per-user via
// the upsert + listLiveForUsers pattern. No producer/talent split.
// =============================================================================

@RoleScope("AUTH")
@Controller({ path: "me/devices", version: "1" })
export class PushController {
  constructor(private readonly devices: DeviceTokenRepository) {}

  @Post()
  @HttpCode(200)
  async register(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(RegisterDeviceInputSchema))
    body: RegisterDeviceInput,
  ): Promise<RegisterDeviceResult> {
    await this.devices.upsert({
      userId: user.userId,
      token: body.token,
      platform: body.platform,
      buildType: body.buildType,
    });
    return { ok: true };
  }

  @Delete(":token")
  @HttpCode(200)
  async revoke(
    @CurrentUser() _user: AuthUser,
    @Param("token") token: string,
  ): Promise<RevokeDeviceResult> {
    // No ownership check — token is a secret; if the caller knows the
    // token, they can revoke it. The token-uniqueness guarantee from
    // Expo means this never affects another user's row.
    await this.devices.revoke(decodeURIComponent(token));
    return { ok: true };
  }
}
