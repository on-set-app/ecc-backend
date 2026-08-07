import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';

import {
  AddRoleInput as AddRoleInputSchema,
  CreateProjectInput as CreateProjectInputSchema,
  ListMyProjectsQuery as ListMyProjectsQuerySchema,
  ReopenApplicationsInput as ReopenApplicationsInputSchema,
  UpdateProjectInput as UpdateProjectInputSchema,
  type AddRoleInput,
  type CreateProjectInput,
  type ListMyProjectsQuery,
  type ProjectView,
  type ReopenApplicationsInput,
  type RoleView,
  type UpdateProjectInput,
} from '@shared';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { RoleScope } from '../../common/decorators/role-scope.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

import { ProjectService } from './project.service';

// =============================================================================
// Producer-side project endpoints. Sprint 1 surface only — submit / close /
// admin moderation land in Sprint 3.
// =============================================================================
@RoleScope('PRODUCER')
@Controller({ path: 'projects', version: '1' })
@Roles('PRODUCER')
export class ProjectController {
  constructor(private readonly projects: ProjectService) {}

  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateProjectInputSchema)) body: CreateProjectInput,
  ): Promise<ProjectView> {
    return this.projects.createForUser(user.userId, body);
  }

  @Get('me')
  async listMine(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListMyProjectsQuerySchema)) query: ListMyProjectsQuery,
  ): Promise<ProjectView[]> {
    return this.projects.listMine(user.userId, query);
  }

  @Get(':id')
  async getOne(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<ProjectView> {
    return this.projects.getOne(user.userId, id);
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UpdateProjectInputSchema)) body: UpdateProjectInput,
  ): Promise<ProjectView> {
    return this.projects.update(user.userId, id, body);
  }

  // ===========================================================================
  // Nested role create — Sprint 2.
  // The nested path keeps the project context explicit at write-time. Flat
  // PATCH/DELETE endpoints live in RoleController so we don't need a path
  // param for the parent on every role mutation.
  // ===========================================================================
  @Post(':projectId/roles')
  async addRole(
    @CurrentUser() user: AuthUser,
    @Param('projectId') projectId: string,
    @Body(new ZodValidationPipe(AddRoleInputSchema)) body: AddRoleInput,
  ): Promise<RoleView> {
    return this.projects.addRole(user.userId, projectId, body);
  }

  // ===========================================================================
  // Submit for review — Sprint 3.
  // POST is correct REST semantics for a state transition: idempotency is
  // enforced server-side (a second submit on the same DRAFT throws 409,
  // a submit on PENDING_REVIEW throws 409 — clients never see a partial
  // success). The path is verb-shaped because submit is an action, not a
  // resource — same convention used by /verifications/:id/approve.
  // ===========================================================================
  @Post(':id/submit')
  async submit(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<ProjectView> {
    return this.projects.submit(user.userId, id);
  }

  /**
   * ON-SET Phase 7 — bring back the roles the apply-deadline sweep closed,
   * against a new future deadline.
   *
   * Its own route rather than a PATCH because PATCH is gated to
   * DRAFT/REJECTED, and extending a deadline is by definition something you
   * do to a live casting call.
   */
  /**
   * ON-SET Phase 9 — wrap a published project.
   *
   * A POST rather than a PATCH for the same reason as submit: PATCH is gated
   * to DRAFT/REJECTED, and closing is by definition something you do to a
   * live casting call. 200 rather than the Nest default 201 — nothing is
   * created, the project comes back mutated.
   *
   * 409 PROJECT_HAS_LIVE_BOOKINGS when an ISSUED or ACCEPTED booking is in
   * the way, carrying the blocking bookings in `params` so the client names
   * them instead of saying "something".
   */
  @Post(':id/close')
  @HttpCode(200)
  async close(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<ProjectView> {
    return this.projects.close(user.userId, id);
  }

  @Post(':id/reopen-applications')
  // 200, not the Nest default 201: nothing is created here. Matches the
  // approve/reject convention on the admin controllers — a POST-as-action
  // that mutates an existing resource and returns it.
  @HttpCode(200)
  async reopenApplications(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(ReopenApplicationsInputSchema))
    body: ReopenApplicationsInput,
  ): Promise<ProjectView> {
    return this.projects.reopenApplications(user.userId, id, body);
  }
}
