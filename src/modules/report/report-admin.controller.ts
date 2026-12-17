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
  ReportListQuery as ReportListQuerySchema,
  ResolveReportInput as ResolveReportInputSchema,
  type AdminReportListResult,
  type AdminReportView,
  type ReportListQuery,
  type ReportView,
  type ResolveReportInput,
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

import { ReportService } from "./report.service";

// =============================================================================
// ReportAdminController — moderation queue surface.
// -----------------------------------------------------------------------------
// All endpoints require role=ADMIN. Mirrors VerificationAdminController +
// ProjectAdminController structure:
//
//   GET   /v1/admin/reports[?status=&priority=&source=&cursor=&limit=]
//   POST  /v1/admin/reports/:id/review     — OPEN → REVIEWING
//   POST  /v1/admin/reports/:id/resolve    — terminal action
//
// AuditLog write happens here (not in the service) so we can capture
// the admin's user id, the action, and the report id together.
// =============================================================================
@RoleScope("ADMIN")
@Controller({ path: "admin/reports", version: "1" })
@Roles("ADMIN")
export class ReportAdminController {
  constructor(
    private readonly reports: ReportService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(ReportListQuerySchema)) query: ReportListQuery,
  ): Promise<AdminReportListResult> {
    return this.reports.listForAdmin(query);
  }

  /**
   * Round 4 set 3: one report in the queue's row shape, whatever its status,
   * so an admin link (a talent block's report) opens it directly. 404 when
   * there is no such report.
   */
  @Get(":id")
  async get(@Param("id") id: string): Promise<AdminReportView> {
    return this.reports.getForAdmin(id);
  }

  @Post(":id/review")
  @HttpCode(200)
  async review(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ReportView> {
    const updated = await this.reports.markReviewing(id);
    await this.audit.log(
      admin.userId,
      MODERATION_AUDIT_ACTIONS.REPORT_REVIEWING,
      "report",
      id,
      undefined,
      ctx,
    );
    return updated;
  }

  @Post(":id/resolve")
  @HttpCode(200)
  async resolve(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(ResolveReportInputSchema))
    body: ResolveReportInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ReportView> {
    const updated = await this.reports.resolve(id, admin.userId, body);
    await this.audit.log(
      admin.userId,
      `report.${body.action.toLowerCase()}`,
      "report",
      id,
      {
        action: body.action,
        reason: body.reason ?? null,
        resolutionNote: body.resolutionNote ?? null,
      },
      ctx,
    );
    return updated;
  }
}
