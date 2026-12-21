import { Controller, Get, HttpCode, Param, Post } from "@nestjs/common";

import type { MyProjectInviteListResult, ProjectView } from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";

import { ProjectTeamService } from "./project-team.service";

// =============================================================================
// ProjectInvitesController — UX phase B6, team invites waiting for the caller.
// -----------------------------------------------------------------------------
//   GET  /v1/project-invites/me                   pending, unexpired
//   POST /v1/project-invites/:inviteId/accept     → the project (ProjectView)
//   POST /v1/project-invites/:inviteId/decline    204
// Matched to the caller's proven sign-in email; any other caller gets 404.
// =============================================================================
@RoleScope("PRODUCER")
@Controller({ path: "project-invites", version: "1" })
@Roles("PRODUCER")
export class ProjectInvitesController {
  constructor(private readonly team: ProjectTeamService) {}

  @Get("me")
  async listMine(
    @CurrentUser() user: AuthUser,
  ): Promise<MyProjectInviteListResult> {
    return this.team.listMyInvites(user.userId);
  }

  @Post(":inviteId/accept")
  @HttpCode(200)
  async accept(
    @CurrentUser() user: AuthUser,
    @Param("inviteId") inviteId: string,
  ): Promise<ProjectView> {
    return this.team.accept(user.userId, inviteId);
  }

  @Post(":inviteId/decline")
  @HttpCode(204)
  async decline(
    @CurrentUser() user: AuthUser,
    @Param("inviteId") inviteId: string,
  ): Promise<void> {
    await this.team.decline(user.userId, inviteId);
  }
}
