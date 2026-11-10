import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from "@nestjs/common";

import {
  CreateSavedSearchInput as CreateSavedSearchInputSchema,
  UpdateSavedSearchInput as UpdateSavedSearchInputSchema,
  type CreateSavedSearchInput,
  type SavedSearchListResult,
  type SavedSearchView,
  type UpdateSavedSearchInput,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { SavedSearchService } from "./saved-search.service";

// =============================================================================
// SavedSearchController — the talent's saved searches (ON-SET 2, T-04/T-05).
// -----------------------------------------------------------------------------
// Scoped to `me`: no route reads or writes another talent's searches, and a
// search id that is not the caller's is a 404.
// =============================================================================
@RoleScope("TALENT")
@Controller({ path: "talents/me/saved-searches", version: "1" })
@Roles("TALENT")
export class SavedSearchController {
  constructor(private readonly searches: SavedSearchService) {}

  /** Newest first, whole (bounded by SAVED_SEARCHES_MAX_PER_TALENT). */
  @Get()
  async list(@CurrentUser() user: AuthUser): Promise<SavedSearchListResult> {
    return this.searches.list(user.userId);
  }

  /** 409 SAVED_SEARCH_LIMIT at the cap. Frequency defaults to DAILY. */
  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateSavedSearchInputSchema))
    body: CreateSavedSearchInput,
  ): Promise<SavedSearchView> {
    return this.searches.create(user.userId, body);
  }

  /** Name and frequency only: filters are immutable (400 if sent). */
  @Patch(":id")
  async update(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(UpdateSavedSearchInputSchema))
    body: UpdateSavedSearchInput,
  ): Promise<SavedSearchView> {
    return this.searches.update(user.userId, id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.searches.remove(user.userId, id);
  }

  /** The talent opened the search: newMatchCount back to 0. */
  @Post(":id/seen")
  @HttpCode(200)
  async markSeen(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<SavedSearchView> {
    return this.searches.markSeen(user.userId, id);
  }
}
