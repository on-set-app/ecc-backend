import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from "@nestjs/common";

import {
  CreateProducerLogoUrlInput as CreateProducerLogoUrlInputSchema,
  CreateProducerProfileInput as CreateProducerProfileInputSchema,
  UpdateProducerProfileInput as UpdateProducerProfileInputSchema,
  type CreateProducerLogoUrlInput,
  type CreateProducerProfileInput,
  type ProducerLifetimeStats,
  type ProducerLogoUrlView,
  type ProducerOwnView,
  type ProducerPlanView,
  type ProducerPublicView,
  type UpdateProducerProfileInput,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { ProducerService } from "./producer.service";

@RoleScope("PRODUCER")
@Controller({ path: "producers", version: "1" })
export class ProducerController {
  constructor(private readonly producer: ProducerService) {}

  @Post("me")
  @Roles("PRODUCER")
  async createOwn(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateProducerProfileInputSchema))
    body: CreateProducerProfileInput,
  ): Promise<ProducerOwnView> {
    const profile = await this.producer.createForUser(user.userId, body);
    return this.producer.getOwnPublicView(profile.userId);
  }

  @Get("me")
  @Roles("PRODUCER")
  async getOwn(@CurrentUser() user: AuthUser): Promise<ProducerOwnView> {
    return this.producer.getOwnPublicView(user.userId);
  }

  @Patch("me")
  @Roles("PRODUCER")
  async updateOwn(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UpdateProducerProfileInputSchema))
    body: UpdateProducerProfileInput,
  ): Promise<ProducerOwnView> {
    await this.producer.updateOwn(user.userId, body);
    // Re-read rather than mapping the bare row: the owner view carries the
    // trust facts, and returning a patch response with projectsCount 0
    // would blank the account screen the client just refreshed from it.
    return this.producer.getOwnPublicView(user.userId);
  }

  /** ON-SET Phase 9 — lifetime numbers for the producer's own account. */
  @Get("me/stats")
  @Roles("PRODUCER")
  async statsForMine(
    @CurrentUser() user: AuthUser,
  ): Promise<ProducerLifetimeStats> {
    return this.producer.lifetimeStats(user.userId);
  }

  /**
   * ON-SET Phase 9 — the plan preview. Nothing here starts a payment, and
   * the price is null until a deployment configures one.
   */
  @Get("me/plan")
  @Roles("PRODUCER")
  planPreview(): ProducerPlanView {
    return this.producer.planPreview();
  }

  /** ON-SET Phase 9 — one-shot upload URL for the company logo. */
  @Post("me/logo-url")
  @Roles("PRODUCER")
  @HttpCode(200)
  async createLogoUrl(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateProducerLogoUrlInputSchema))
    body: CreateProducerLogoUrlInput,
  ): Promise<ProducerLogoUrlView> {
    return this.producer.createLogoUploadUrl(user.userId, body);
  }

  @Public()
  @Get(":id")
  async getById(@Param("id") id: string): Promise<ProducerPublicView> {
    return this.producer.getPublicView(id);
  }
}
