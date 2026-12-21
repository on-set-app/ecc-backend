import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from "@nestjs/common";

import {
  SavedTalentListQuery as SavedTalentListQuerySchema,
  type SavedTalentList,
  type SavedTalentListQuery,
  type SaveTalentResult,
  type UnsaveTalentResult,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../../common/decorators/current-user.decorator";
import { RoleScope } from "../../../common/decorators/role-scope.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../../common/pipes/zod-validation.pipe";

import { SavedTalentService } from "./saved-talent.service";

// =============================================================================
// SavedTalentController — talent profile phase (B5), producers only.
// -----------------------------------------------------------------------------
//   POST   /v1/talents/:id/save            — save (idempotent) → 200
//   DELETE /v1/talents/:id/save            — unsave (idempotent) → 200
//   GET    /v1/producers/me/saved-talent   — ?cursor&limit, newest save first
// A talent or admin token is refused by the scope (403); no token is 401.
// =============================================================================
@RoleScope("PRODUCER")
@Controller({ version: "1" })
@Roles("PRODUCER")
export class SavedTalentController {
  constructor(private readonly saved: SavedTalentService) {}

  @Post("talents/:id/save")
  @HttpCode(200)
  save(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<SaveTalentResult> {
    return this.saved.save(user.userId, id);
  }

  /** Works whatever became of the talent, so a save can always be removed. */
  @Delete("talents/:id/save")
  @HttpCode(200)
  unsave(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<UnsaveTalentResult> {
    return this.saved.unsave(user.userId, id);
  }

  @Get("producers/me/saved-talent")
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(SavedTalentListQuerySchema))
    query: SavedTalentListQuery,
  ): Promise<SavedTalentList> {
    return this.saved.list(user.userId, query);
  }
}
