import { Body, Controller, Get, Param, Patch, Post } from "@nestjs/common";

import {
  CreateClientLinkInput as CreateClientLinkInputSchema,
  UpdateClientLinkInput as UpdateClientLinkInputSchema,
  type ClientLinkDetail,
  type ClientLinkListResult,
  type ClientLinkView,
  type CreateClientLinkInput,
  type UpdateClientLinkInput,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { ClientLinkService } from "./client-link.service";

// =============================================================================
// ClientLinkController — R-18, the producer's client links.
// -----------------------------------------------------------------------------
//   GET    /v1/projects/:projectId/client-links   newest first
//   POST   /v1/projects/:projectId/client-links   create (409 CLIENT_LINK_LIMIT)
//   GET    /v1/client-links/:id                   detail + latest picks
//   PATCH  /v1/client-links/:id                   rename / off / on / extend
// Producer only; 404 unless the caller owns the project.
// =============================================================================
@RoleScope("PRODUCER")
@Controller({ version: "1" })
@Roles("PRODUCER")
export class ClientLinkController {
  constructor(private readonly links: ClientLinkService) {}

  @Get("projects/:projectId/client-links")
  async list(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
  ): Promise<ClientLinkListResult> {
    return this.links.list(user.userId, projectId);
  }

  @Post("projects/:projectId/client-links")
  async create(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
    @Body(new ZodValidationPipe(CreateClientLinkInputSchema))
    body: CreateClientLinkInput,
  ): Promise<ClientLinkView> {
    return this.links.create(user.userId, projectId, body);
  }

  @Get("client-links/:id")
  async detail(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<ClientLinkDetail> {
    return this.links.detail(user.userId, id);
  }

  @Patch("client-links/:id")
  async update(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(UpdateClientLinkInputSchema))
    body: UpdateClientLinkInput,
  ): Promise<ClientLinkView> {
    return this.links.update(user.userId, id, body);
  }
}
