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
  CreateProjectInviteInput as CreateProjectInviteInputSchema,
  UpdateProjectMemberInput as UpdateProjectMemberInputSchema,
  type CreateProjectInviteInput,
  type ProjectInviteView,
  type ProjectTeamMemberView,
  type ProjectTeamView,
  type UpdateProjectMemberInput,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { ProjectTeamService } from "./project-team.service";

// =============================================================================
// ProjectTeamController — UX phase B6, a project's team.
// -----------------------------------------------------------------------------
//   GET    /v1/projects/:projectId/team                           everyone on it
//   POST   /v1/projects/:projectId/team/invites                   owner, 201
//   POST   /v1/projects/:projectId/team/invites/:inviteId/resend  owner
//   DELETE /v1/projects/:projectId/team/invites/:inviteId         owner, 204
//   PATCH  /v1/projects/:projectId/team/members/:userId           owner
//   DELETE /v1/projects/:projectId/team/members/:userId           owner, 204
//                                         (`me`: a member leaves the team)
// 404 without access to the project, 403 PROJECT_PERMISSION_DENIED for a
// member whose permission does not allow the call.
// =============================================================================
@RoleScope("PRODUCER")
@Controller({ path: "projects/:projectId/team", version: "1" })
@Roles("PRODUCER")
export class ProjectTeamController {
  constructor(private readonly team: ProjectTeamService) {}

  @Get()
  async get(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
  ): Promise<ProjectTeamView> {
    return this.team.getTeam(user.userId, projectId);
  }

  @Post("invites")
  @HttpCode(201)
  async invite(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
    @Body(new ZodValidationPipe(CreateProjectInviteInputSchema))
    body: CreateProjectInviteInput,
  ): Promise<ProjectInviteView> {
    return this.team.createInvite(user.userId, projectId, body);
  }

  @Post("invites/:inviteId/resend")
  @HttpCode(200)
  async resend(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
    @Param("inviteId") inviteId: string,
  ): Promise<ProjectInviteView> {
    return this.team.resendInvite(user.userId, projectId, inviteId);
  }

  @Delete("invites/:inviteId")
  @HttpCode(204)
  async revoke(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
    @Param("inviteId") inviteId: string,
  ): Promise<void> {
    await this.team.revokeInvite(user.userId, projectId, inviteId);
  }

  @Patch("members/:userId")
  async updateMember(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
    @Param("userId") memberUserId: string,
    @Body(new ZodValidationPipe(UpdateProjectMemberInputSchema))
    body: UpdateProjectMemberInput,
  ): Promise<ProjectTeamMemberView> {
    return this.team.updateMember(user.userId, projectId, memberUserId, body);
  }

  @Delete("members/:userId")
  @HttpCode(204)
  async removeMember(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
    @Param("userId") memberUserId: string,
  ): Promise<void> {
    await this.team.removeMember(user.userId, projectId, memberUserId);
  }
}
