import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  Patch,
  Post,
} from "@nestjs/common";

import {
  UpdateRoleInput as UpdateRoleInputSchema,
  type RoleView,
  type UpdateRoleInput,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { ProjectService } from "./project.service";

// =============================================================================
// Flat role mutation surface — PATCH / DELETE / close / reopen by role id.
// CREATE lives at POST /v1/projects/:projectId/roles in ProjectController so
// the parent project is always explicit at attach-time. Once you've got a
// role id, the parent is implicit and a flat path keeps clients ergonomic.
// =============================================================================
@RoleScope("PRODUCER")
@Controller({ path: "roles", version: "1" })
@Roles("PRODUCER")
export class RoleController {
  constructor(private readonly projects: ProjectService) {}

  @Patch(":id")
  async update(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(UpdateRoleInputSchema)) body: UpdateRoleInput,
  ): Promise<RoleView> {
    return this.projects.updateRole(user.userId, id, body);
  }

  /**
   * Stop casting this role. Sets `closedAt`, keeps every application,
   * invitation and booking; the project stays live (no re-review).
   * Idempotent. 409 ROLE_NOT_CLOSABLE unless the project is PUBLISHED.
   * 200, not 201 — nothing is created (same as POST /projects/:id/close).
   */
  @Post(":id/close")
  @HttpCode(200)
  async close(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<RoleView> {
    return this.projects.closeRole(user.userId, id);
  }

  /**
   * Undo close. 409 ROLE_NOT_REOPENABLE (params.reason) unless the project
   * is PUBLISHED, its shoot hasn't ended and its apply deadline is ahead.
   */
  @Post(":id/reopen")
  @HttpCode(200)
  async reopen(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<RoleView> {
    return this.projects.reopenRole(user.userId, id);
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.projects.deleteRole(user.userId, id);
  }
}
