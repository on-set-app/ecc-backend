import { Body, Controller, HttpCode, Put } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";

import { SetPhoneInput } from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { UserPhoneService, type PhoneView } from "./user-phone.service";

@RoleScope("AUTH")
@Controller({ path: "me", version: "1" })
export class UserPhoneController {
  constructor(private readonly phones: UserPhoneService) {}

  @Put("phone")
  @HttpCode(200)
  // A unique column answers 409 for a taken number; the limit keeps that
  // answer from being used to test numbers in bulk.
  @Throttle({ default: { limit: 20, ttl: 3600_000 } })
  async setPhone(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(SetPhoneInput)) body: SetPhoneInput,
  ): Promise<PhoneView> {
    return this.phones.setPhone(user.userId, body.phone);
  }
}
