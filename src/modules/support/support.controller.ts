import { Body, Controller, HttpCode, Post } from "@nestjs/common";

import {
  CreateSupportRequestInput as CreateSupportRequestInputSchema,
  type CreateSupportRequestInput,
  type SupportRequestView,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { SupportService } from "./support.service";

// =============================================================================
// SupportController — UX phase B8, "Contact support" from settings.
// -----------------------------------------------------------------------------
//   POST /v1/support   { subject, message }  → 201 the stored request
// TALENT or PRODUCER, like POST /v1/reports: no token 401, an admin token
// 403. A write, so a suspended account gets 403 ACCOUNT_SUSPENDED (with the
// appeal contact). Per-account limits answer 429 RATE_LIMITED.
// =============================================================================
@RoleScope("AUTH")
@Controller({ path: "support", version: "1" })
@Roles("TALENT", "PRODUCER")
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post()
  @HttpCode(201)
  submit(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateSupportRequestInputSchema))
    body: CreateSupportRequestInput,
  ): Promise<SupportRequestView> {
    return this.support.submit(user.userId, body);
  }
}
