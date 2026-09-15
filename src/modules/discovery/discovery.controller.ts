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
  DiscoverRolesQuery as DiscoverRolesQuerySchema,
  SavedRolesQuery as SavedRolesQuerySchema,
  type DiscoverRoleView,
  type DiscoverRolesQuery,
  type DiscoverRolesResult,
  type SavedRolesQuery,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { DiscoveryService } from "./discovery.service";

// =============================================================================
// DiscoveryController — talent-facing role discovery (Sprint 5).
// -----------------------------------------------------------------------------
// `GET /v1/discover/roles` — paginated feed of open roles. Talent-only: we
// require an authenticated talent so the feed can be personalized in the
// future (skill match, dialect rank, blocked-producers exclusion). For
// Sprint 5 lite, the only personalization is the @Roles('TALENT') gate
// itself — every signed-in talent sees the same chronological list.
// =============================================================================
@RoleScope("TALENT")
@Controller({ path: "discover", version: "1" })
@Roles("TALENT")
export class DiscoveryController {
  constructor(private readonly discovery: DiscoveryService) {}

  @Get("roles")
  async listOpenRoles(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(DiscoverRolesQuerySchema))
    query: DiscoverRolesQuery,
  ): Promise<DiscoverRolesResult> {
    return this.discovery.listOpenRoles(user.userId, query);
  }

  /**
   * Single-role read for the talent role detail screen. Returns the same
   * shape as a list row + the full description body (which is already
   * carried by DiscoverRoleView), plus the actor's `myApplicationStatus`
   * so the UI can branch on "you applied" without a 2nd round-trip.
   * 404 if the role isn't currently open.
   */
  @Get("roles/:id")
  async getOpenRole(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<DiscoverRoleView> {
    return this.discovery.getOpenRole(user.userId, id);
  }

  // ===========================================================================
  // Saved casting calls / drafts (ON-SET Phase 7)
  // ===========================================================================

  /**
   * The talent's drafts, newest save first. Unlike the feed this includes
   * roles that have since closed, each carrying `closedAt` — a saved item
   * that disappears without explanation reads as a bug.
   *
   * Pagination only. See `SavedRolesQuery` for why this route does not
   * take the feed's facets or `sort`.
   */
  @Get("saved")
  async listSaved(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(SavedRolesQuerySchema))
    query: SavedRolesQuery,
  ): Promise<DiscoverRolesResult> {
    return this.discovery.listSavedRoles(
      user.userId,
      query.limit,
      query.cursor,
    );
  }

  /** Idempotent — a double-tapped bookmark must not 409. */
  @Post("roles/:id/save")
  @HttpCode(204)
  async saveRole(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.discovery.saveRole(user.userId, id);
  }

  /** Idempotent, and works on closed roles so drafts can always be emptied. */
  @Delete("roles/:id/save")
  @HttpCode(204)
  async unsaveRole(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.discovery.unsaveRole(user.userId, id);
  }
}
