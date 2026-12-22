import { Body, Controller, Get, Post } from "@nestjs/common";

import {
  CreateVerificationDocUrlInput as CreateVerificationDocUrlInputSchema,
  CreateVerificationInput as CreateVerificationInputSchema,
  type CreateVerificationDocUrlInput,
  type CreateVerificationInput,
  type ProducerVerificationSummary,
  type VerificationDocUrlView,
  type VerificationView,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { ProducerVerificationService } from "./producer-verification.service";
import { VerificationService } from "./verification.service";

// =============================================================================
// Self-service verification endpoints.
// -----------------------------------------------------------------------------
// ⚠️ ON-SET Phase 6 widened this controller from `@Roles('PRODUCER')` to any
// authenticated user, because talents now file identity documents here too.
//
// That means the decorator no longer distinguishes who may file what. The
// per-kind check moved into VerificationService.resolveFiler, which can see
// the caller's profiles — a talent filing FILM_SYNDICATE, or a company
// filing NATIONAL_ID (round 4 set 2: only individual producers do), is
// rejected there with 403. Do not assume this controller is still gated by
// role; only GET me/summary is (producers).
// UX phase B1: the class-level @Roles only refuses an account with no type
// yet (ACCOUNT_TYPE_REQUIRED); AUTH already means talent or producer.
// =============================================================================
@RoleScope("AUTH")
@Controller({ path: "verifications", version: "1" })
@Roles("TALENT", "PRODUCER")
export class VerificationController {
  constructor(
    private readonly verifications: VerificationService,
    private readonly producerVerification: ProducerVerificationService,
  ) {}

  /**
   * Presign an upload into the caller's private identity prefix.
   *
   * Separate from `/media/upload-url` on purpose: that pipeline is
   * talent-scoped and mints public URLs. Neither is right for a government
   * document.
   */
  @Post("upload-url")
  async createDocUploadUrl(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateVerificationDocUrlInputSchema))
    body: CreateVerificationDocUrlInput,
  ): Promise<VerificationDocUrlView> {
    return this.verifications.createDocUploadUrl(user.userId, body);
  }

  @Post()
  async submit(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateVerificationInputSchema))
    body: CreateVerificationInput,
  ): Promise<VerificationView> {
    return this.verifications.create(user.userId, body);
  }

  @Get("me")
  async listMine(@CurrentUser() user: AuthUser): Promise<VerificationView[]> {
    return this.verifications.listForUser(user.userId);
  }

  /**
   * Round 4 set 2 — the producer's business verification as one state: the
   * only place the producer app reads it from. Producers only (403 for any
   * other role; 403 PRODUCER_PROFILE_REQUIRED before onboarding finishes).
   */
  @Roles("PRODUCER")
  @Get("me/summary")
  async mySummary(
    @CurrentUser() user: AuthUser,
  ): Promise<ProducerVerificationSummary> {
    return this.producerVerification.summaryForUser(user.userId);
  }
}
