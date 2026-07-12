import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';

import {
  ListProjectsAdminQuery as ListProjectsAdminQuerySchema,
  RejectProjectInput as RejectProjectInputSchema,
  type ListProjectsAdminQuery,
  type ProjectView,
  type RejectProjectInput,
} from '@shared';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { RoleScope } from '../../common/decorators/role-scope.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

import { ProjectService } from './project.service';

// =============================================================================
// ProjectAdminController — Sprint 3 admin moderation surface.
// -----------------------------------------------------------------------------
// All endpoints require role=ADMIN. Mirrors the structure of
// VerificationAdminController so the admin UX (whichever client implements
// it) sees a consistent moderation contract:
//
//   GET   /v1/admin/projects[?status=...]       — moderation queue
//   POST  /v1/admin/projects/:id/approve        — DRAFT moderation pass
//   POST  /v1/admin/projects/:id/reject         — with required reason
//
// Submit (DRAFT → PENDING_REVIEW) lives on the producer-facing
// ProjectController; close-role lands in Sprint 4.
// =============================================================================
@RoleScope('ADMIN')
@Controller({ path: 'admin/projects', version: '1' })
@Roles('ADMIN')
export class ProjectAdminController {
  constructor(private readonly projects: ProjectService) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(ListProjectsAdminQuerySchema))
    query: ListProjectsAdminQuery,
  ): Promise<ProjectView[]> {
    return this.projects.listForAdmin(query);
  }

  /**
   * Approve a project. 200 (not 201) because we're transitioning an existing
   * resource, not creating a new one. The transactional side effect (flip
   * canSearchTalent on the producer profile) lands inside the service.
   */
  @Post(':id/approve')
  @HttpCode(200)
  async approve(
    @Param('id') id: string,
    @CurrentUser() admin: AuthUser,
  ): Promise<ProjectView> {
    return this.projects.approve(id, admin.userId);
  }

  /**
   * Reject a project with a required reason. The reason is stored on the
   * project so the producer sees it on the next read (and the mobile detail
   * screen renders the rejection banner from `ProjectView.rejectionReason`).
   */
  @Post(':id/reject')
  @HttpCode(200)
  async reject(
    @Param('id') id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(RejectProjectInputSchema)) body: RejectProjectInput,
  ): Promise<ProjectView> {
    return this.projects.reject(id, admin.userId, body);
  }
}
