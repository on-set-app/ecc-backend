import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import {
  ReportListQuery as ReportListQuerySchema,
  ResolveReportInput as ResolveReportInputSchema,
  type ReportListQuery,
  type ReportListResult,
  type ReportView,
  type ResolveReportInput,
} from '@shared';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { RoleScope } from '../../common/decorators/role-scope.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PrismaService } from '../../infra/prisma/prisma.service';

import { ReportService } from './report.service';

// =============================================================================
// ReportAdminController — moderation queue surface.
// -----------------------------------------------------------------------------
// All endpoints require role=ADMIN. Mirrors VerificationAdminController +
// ProjectAdminController structure:
//
//   GET   /v1/admin/reports[?status=&priority=&cursor=&limit=]
//   POST  /v1/admin/reports/:id/review     — OPEN → REVIEWING
//   POST  /v1/admin/reports/:id/resolve    — terminal action
//
// AuditLog write happens here (not in the service) so we can capture
// the admin's user id, the action, and the report id together.
// =============================================================================
@RoleScope('ADMIN')
@Controller({ path: 'admin/reports', version: '1' })
@Roles('ADMIN')
export class ReportAdminController {
  constructor(
    private readonly reports: ReportService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(ReportListQuerySchema)) query: ReportListQuery,
  ): Promise<ReportListResult> {
    return this.reports.listForAdmin(query);
  }

  @Post(':id/review')
  @HttpCode(200)
  async review(
    @Param('id') id: string,
    @CurrentUser() admin: AuthUser,
  ): Promise<ReportView> {
    const updated = await this.reports.markReviewing(id);
    await this.audit(admin.userId, 'report.reviewing', id);
    return updated;
  }

  @Post(':id/resolve')
  @HttpCode(200)
  async resolve(
    @Param('id') id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(ResolveReportInputSchema)) body: ResolveReportInput,
  ): Promise<ReportView> {
    const updated = await this.reports.resolve(id, admin.userId, body);
    await this.audit(admin.userId, `report.${body.action.toLowerCase()}`, id, {
      action: body.action,
      resolutionNote: body.resolutionNote ?? null,
    });
    return updated;
  }

  /**
   * AuditLog writer — best-effort. Audit failure must not roll back the
   * resolution itself (the user-visible action already happened).
   */
  private async audit(
    actorId: string,
    action: string,
    reportId: string,
    params?: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          actorId,
          action,
          subjectType: 'report',
          subjectId: reportId,
          params: (params ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
    } catch {
      // Silent — audit is observability, not a business invariant.
    }
  }
}
