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
  CreateApplicationInput as CreateApplicationInputSchema,
  ListProjectApplicationsQuery as ListProjectApplicationsQuerySchema,
  type ApplicationListResult,
  type ApplicationView,
  type CreateApplicationInput,
  type ListProjectApplicationsQuery,
} from "@shared";
import { z } from "zod";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { ApplicationService } from "./application.service";

// Talent-side query for "my applications" list — bare cursor pagination,
// no folder filter. Inline because it's only used here.
const ListMyApplicationsQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
type ListMyApplicationsQuery = z.infer<typeof ListMyApplicationsQuery>;

// =============================================================================
// ApplicationController — talent-facing application surface (Sprint 4).
// -----------------------------------------------------------------------------
//   POST  /v1/roles/:roleId/applications         — apply
//   GET   /v1/applications/me                    — own applications, paginated
//   POST  /v1/applications/:id/withdraw          — soft cancel
//
// All endpoints require role=TALENT. Producer-facing endpoints live on
// ApplicationProducerController.
// =============================================================================
@RoleScope("TALENT")
@Controller({ version: "1" })
@Roles("TALENT")
export class ApplicationController {
  constructor(private readonly applications: ApplicationService) {}

  @Post("roles/:roleId/applications")
  async apply(
    @CurrentUser() user: AuthUser,
    @Param("roleId") roleId: string,
    @Body(new ZodValidationPipe(CreateApplicationInputSchema))
    body: CreateApplicationInput,
  ): Promise<ApplicationView> {
    return this.applications.apply(user.userId, roleId, body);
  }

  @Get("applications/me")
  async listMine(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListMyApplicationsQuery))
    query: ListMyApplicationsQuery,
  ): Promise<ApplicationListResult> {
    return this.applications.listForTalent(
      user.userId,
      query.cursor,
      query.limit,
    );
  }

  @Post("applications/:id/withdraw")
  @HttpCode(200)
  async withdraw(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ApplicationView> {
    return this.applications.withdraw(user.userId, id);
  }
}

// Re-export to silence unused-import lint when the project surface is
// extracted to a separate file. (Producer surface lives in its own
// controller below for clean role-scoping.)
export { ListProjectApplicationsQuerySchema as _ListProjectApplicationsQuerySchema };
export type { ListProjectApplicationsQuery as _ListProjectApplicationsQuery };
