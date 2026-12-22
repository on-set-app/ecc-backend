import { Body, Controller, Get, HttpCode, Put } from "@nestjs/common";

import {
  SetPlanInput as SetPlanInputSchema,
  type PlanView,
  type SetPlanInput,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { PlanService } from "./plan.service";

// =============================================================================
// PlanController — UX phase B4 (docs/ux-phase/B4-plans.md).
// -----------------------------------------------------------------------------
//   GET /v1/me/plan   — the account's plan
//   PUT /v1/me/plan   — set FREE (idempotent), with the optional
//                       PLAN_CONFIRMATION tick; PRO is 403
//                       PLAN_PRO_STORE_ONLY (2026-12-22), see PlanService
// TALENT or PRODUCER (AUTH scope): an admin token is 403, no token 401. The
// PUT is a write, so a suspended account gets ACCOUNT_SUSPENDED.
// =============================================================================
@RoleScope("AUTH")
@Controller({ path: "me/plan", version: "1" })
export class PlanController {
  constructor(private readonly plans: PlanService) {}

  @Get()
  get(@CurrentUser() user: AuthUser): Promise<PlanView> {
    return this.plans.get(user.userId);
  }

  @Put()
  @HttpCode(200)
  set(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(SetPlanInputSchema)) body: SetPlanInput,
  ): Promise<PlanView> {
    return this.plans.set(user.userId, body);
  }
}
