import { Body, Controller, Get, HttpCode, Patch } from "@nestjs/common";

import {
  UpdateNotificationSettingsInput as UpdateNotificationSettingsInputSchema,
  type NotificationSettingsView,
  type UpdateNotificationSettingsInput,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { NotificationSettingsRepository } from "./notification-settings.repository";

// =============================================================================
// NotificationSettingsController — UX phase B8, the push switch in settings.
// -----------------------------------------------------------------------------
//   GET   /v1/me/notification-settings                → { pushEnabled }
//   PATCH /v1/me/notification-settings { pushEnabled } → { pushEnabled }
// Any signed-in mobile account (AUTH scope): no token 401, an admin token
// 403. The PATCH is a write, so a suspended account gets 403
// ACCOUNT_SUSPENDED. Off means PushService sends that account nothing (the
// filter sits in the token read, DeviceTokenRepository.listLiveForUsers);
// bell rows and device tokens are untouched, so on works again at once.
// =============================================================================
@RoleScope("AUTH")
@Controller({ path: "me/notification-settings", version: "1" })
export class NotificationSettingsController {
  constructor(private readonly settings: NotificationSettingsRepository) {}

  @Get()
  async get(@CurrentUser() user: AuthUser): Promise<NotificationSettingsView> {
    return { pushEnabled: await this.settings.getPushEnabled(user.userId) };
  }

  @Patch()
  @HttpCode(200)
  async update(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UpdateNotificationSettingsInputSchema))
    body: UpdateNotificationSettingsInput,
  ): Promise<NotificationSettingsView> {
    return {
      pushEnabled: await this.settings.setPushEnabled(
        user.userId,
        body.pushEnabled,
      ),
    };
  }
}
