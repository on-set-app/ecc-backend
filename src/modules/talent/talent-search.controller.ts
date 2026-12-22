import { Controller, Get, Query } from "@nestjs/common";

import {
  TalentCountQuery as TalentCountQuerySchema,
  TalentSearchQuery as TalentSearchQuerySchema,
  type TalentCountQuery,
  type TalentCountResult,
  type TalentSearchQuery,
  type TalentSearchResult,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { TalentService } from "./talent.service";

// =============================================================================
// TalentSearchController — Sprint 3 producer-facing talent browse.
// -----------------------------------------------------------------------------
// Separate from `TalentController` because the role scope is different
// (PRODUCER, not TALENT). Mounted on the same /talents path with `?` query
// — the endpoint is reached as `GET /v1/talents?category=...`.
//
// Gating: TalentService.search throws `ProducerNotApprovedForSearchError`
// (PRODUCER_NOT_APPROVED_FOR_SEARCH, 403) when the producer hasn't yet
// published a project. The mobile client renders this as a CTA to publish
// a project first.
//
// Talent search phase: GET /v1/talents/count, the live count behind the
// filter sheet, behind the same gate. TalentModule lists this controller
// before TalentController, so `count` is matched here and never read as the
// `:id` of GET /v1/talents/:id.
// =============================================================================
@RoleScope("PRODUCER")
@Controller({ path: "talents", version: "1" })
@Roles("PRODUCER")
export class TalentSearchController {
  constructor(private readonly talent: TalentService) {}

  @Get()
  async search(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(TalentSearchQuerySchema))
    query: TalentSearchQuery,
  ): Promise<TalentSearchResult> {
    return this.talent.search(user.userId, query);
  }

  @Get("count")
  async count(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(TalentCountQuerySchema))
    query: TalentCountQuery,
  ): Promise<TalentCountResult> {
    return this.talent.count(user.userId, query);
  }
}
