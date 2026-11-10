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
  BulkRejectApplicationsInput as BulkRejectApplicationsInputSchema,
  ListProjectApplicationsQuery as ListProjectApplicationsQuerySchema,
  type ApplicationListResult,
  type ApplicationView,
  type BulkRejectApplicationsInput,
  type BulkRejectApplicationsResult,
  type ListProjectApplicationsQuery,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { ApplicationService } from "./application.service";

// =============================================================================
// ApplicationProducerController — producer-facing application surface.
// -----------------------------------------------------------------------------
//   GET   /v1/projects/:projectId/applications   — list (?folder=…&cursor=&limit=)
//   GET   /v1/applications/:id                   — one (with talent preview)
//   POST  /v1/applications/:id/shortlist         — SUBMITTED → SHORTLISTED
//   POST  /v1/applications/:id/unshortlist       — SHORTLISTED → SUBMITTED
//   POST  /v1/applications/:id/reject            — SUBMITTED|SHORTLISTED → REJECTED
//   POST  /v1/applications/reject                — the same for 1..50 ids at once
// =============================================================================
@RoleScope("PRODUCER")
@Controller({ version: "1" })
@Roles("PRODUCER")
export class ApplicationProducerController {
  constructor(private readonly applications: ApplicationService) {}

  @Get("projects/:projectId/applications")
  async listForProject(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
    @Query(new ZodValidationPipe(ListProjectApplicationsQuerySchema))
    query: ListProjectApplicationsQuery,
  ): Promise<ApplicationListResult> {
    return this.applications.listForProducer(user.userId, projectId, query);
  }

  @Get("applications/:id")
  async getOne(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ApplicationView> {
    return this.applications.getOneForProducer(user.userId, id);
  }

  @Post("applications/:id/shortlist")
  @HttpCode(200)
  async shortlist(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ApplicationView> {
    return this.applications.shortlist(user.userId, id);
  }

  /**
   * ON-SET Phase 9 — SHORTLISTED → SUBMITTED.
   *
   * Deliberately silent: no event, no notification. See the service method
   * for why retracting a shortlist notification is worse than not sending
   * one.
   */
  @Post("applications/:id/unshortlist")
  @HttpCode(200)
  async unshortlist(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ApplicationView> {
    return this.applications.unshortlist(user.userId, id);
  }

  @Post("applications/:id/reject")
  @HttpCode(200)
  async reject(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ApplicationView> {
    return this.applications.reject(user.userId, id);
  }

  /**
   * ON-SET 2 (R-17) — bulk "Not this time". Body `{ applicationIds }`
   * (1..MAX_BULK_REJECT). 404 and no writes when any id is not this
   * producer's; final-state ids come back SKIPPED. Declared after
   * `applications/:id/reject`, which has one more segment, so the two
   * never match the same path.
   */
  @Post("applications/reject")
  @HttpCode(200)
  async rejectMany(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(BulkRejectApplicationsInputSchema))
    body: BulkRejectApplicationsInput,
  ): Promise<BulkRejectApplicationsResult> {
    return this.applications.rejectMany(user.userId, body.applicationIds);
  }
}
