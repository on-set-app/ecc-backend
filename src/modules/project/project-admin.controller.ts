import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from "@nestjs/common";

import {
  AdminProjectListQuery as AdminProjectListQuerySchema,
  RejectProjectInput as RejectProjectInputSchema,
  type AdminProjectListItem,
  type AdminProjectListQuery,
  type AdminProjectReviewView,
  type ProjectView,
  type RejectProjectInput,
} from "@shared";

import { AuditCtx } from "../../common/decorators/audit-context.decorator";
import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import {
  AuditService,
  type AuditRequestContext,
} from "../../infra/audit/audit.service";

import { MODERATION_AUDIT_ACTIONS } from "../moderation/moderation.constants";

import { ProjectModerationService } from "./project-moderation.service";
import { ProjectReviewService } from "./project-review.service";

// =============================================================================
// ProjectAdminController — Sprint 3 admin moderation surface.
// -----------------------------------------------------------------------------
// All endpoints require role=ADMIN. Mirrors the structure of
// VerificationAdminController so the admin UX (whichever client implements
// it) sees a consistent moderation contract:
//
//   GET   /v1/admin/projects[?status=&hidden=]  — moderation queue, oldest first
//   GET   /v1/admin/projects/:id                — review detail + producer + signals
//   POST  /v1/admin/projects/:id/approve        — DRAFT moderation pass
//   POST  /v1/admin/projects/:id/reject         — with required reason
//
// QA 2026-11-02: decisions go through ProjectModerationService — one winner
// under parallel calls (losers 409), producer notified, audit row only for
// the winner. Hide/unhide is /v1/admin/moderation (any subject type).
//
// Submit (DRAFT → PENDING_REVIEW) lives on the producer-facing
// ProjectController; close-role lands in Sprint 4.
// =============================================================================
@RoleScope("ADMIN")
@Controller({ path: "admin/projects", version: "1" })
@Roles("ADMIN")
export class ProjectAdminController {
  constructor(
    private readonly projects: ProjectModerationService,
    private readonly audit: AuditService,
    private readonly review: ProjectReviewService,
  ) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(AdminProjectListQuerySchema))
    query: AdminProjectListQuery,
  ): Promise<AdminProjectListItem[]> {
    return this.projects.listForAdmin(query);
  }

  @Get(":id")
  async getForReview(@Param("id") id: string): Promise<AdminProjectReviewView> {
    return this.review.getForAdminReview(id);
  }

  /**
   * Approve a project. 200 (not 201) because we're transitioning an existing
   * resource, not creating a new one. The transactional side effect (flip
   * canSearchTalent on the producer profile) lands inside the service.
   *
   * Round 4 (G): a FIRST publish re-runs the submit deadline rules — 409
   * PROJECT_APPLY_DEADLINE_REQUIRED / _PAST / _AFTER_SHOOT, with a `detail`
   * telling the moderator to reject so the producer can fix the date, and
   * nothing written. Re-approving a project that was already live is not
   * gated.
   */
  @Post(":id/approve")
  @HttpCode(200)
  async approve(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ProjectView> {
    const updated = await this.projects.approve(id, admin.userId);
    await this.audit.log(
      admin.userId,
      MODERATION_AUDIT_ACTIONS.PROJECT_APPROVE,
      "project",
      id,
      undefined,
      ctx,
    );
    return updated;
  }

  /**
   * Reject a project with a required reason. The reason is stored on the
   * project so the producer sees it on the next read (and the mobile detail
   * screen renders the rejection banner from `ProjectView.rejectionReason`).
   */
  @Post(":id/reject")
  @HttpCode(200)
  async reject(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(RejectProjectInputSchema))
    body: RejectProjectInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ProjectView> {
    const updated = await this.projects.reject(id, admin.userId, body);
    await this.audit.log(
      admin.userId,
      MODERATION_AUDIT_ACTIONS.PROJECT_REJECT,
      "project",
      id,
      { reason: body.reason },
      ctx,
    );
    return updated;
  }
}
