import { Controller, HttpCode, Param, Post } from "@nestjs/common";

import { TalentPromptParam, type TalentPrompt } from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { TalentPromptsService } from "./talent-prompts.service";

// =============================================================================
// TalentPromptsController — round 4 set 3 one-time prompts (contract §1.3).
// -----------------------------------------------------------------------------
// POST /v1/talents/me/prompts/:prompt/dismiss → 204, idempotent. An unknown
// prompt is 400 VALIDATION_FAILED. The pending list itself rides the owner
// view of GET/PATCH /v1/talents/me (`pendingPrompts`).
// =============================================================================
@RoleScope("TALENT")
@Controller({ path: "talents/me/prompts", version: "1" })
@Roles("TALENT")
export class TalentPromptsController {
  constructor(private readonly prompts: TalentPromptsService) {}

  @Post(":prompt/dismiss")
  @HttpCode(204)
  async dismiss(
    @CurrentUser() user: AuthUser,
    @Param("prompt", new ZodValidationPipe(TalentPromptParam))
    prompt: TalentPrompt,
  ): Promise<void> {
    await this.prompts.dismiss(user.userId, prompt);
  }
}
