import { Body, Controller, HttpCode, Post } from "@nestjs/common";

import {
  CreateReportInput as CreateReportInputSchema,
  type CreateReportInput,
  type ReportView,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { ReportService } from "./report.service";

// =============================================================================
// ReportController — user-facing report submission.
// -----------------------------------------------------------------------------
// Both TALENT and PRODUCER can submit. ADMIN doesn't submit reports — they
// resolve them via ReportAdminController. The service is idempotent on
// (reporterId, subjectType, subjectId, OPEN), so accidental double-taps
// from the mobile sheet return the existing report id without creating
// duplicate rows in the queue.
// =============================================================================
@RoleScope("AUTH")
@Controller({ path: "reports", version: "1" })
@Roles("TALENT", "PRODUCER")
export class ReportController {
  constructor(private readonly reports: ReportService) {}

  @Post()
  @HttpCode(201)
  async submit(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateReportInputSchema))
    body: CreateReportInput,
  ): Promise<ReportView> {
    return this.reports.submit(user.userId, body);
  }
}
