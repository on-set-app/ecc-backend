import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";

import {
  BlockPreviewQuery as BlockPreviewQuerySchema,
  BlockProducerInput as BlockProducerInputSchema,
  CreateTalentProfileInput as CreateTalentProfileInputSchema,
  ExternalCreditInput as ExternalCreditInputSchema,
  GuardianSetupInput as GuardianSetupInputSchema,
  UpdateTalentPrivacyInput as UpdateTalentPrivacyInputSchema,
  UpdateTalentProfileInput as UpdateTalentProfileInputSchema,
  type BlockPreviewQuery,
  type BlockPreviewResult,
  type BlockProducerInput,
  type BlockProducerResult,
  type BlockedProducerList,
  type CreateTalentProfileInput,
  type ExternalCreditInput,
  type ExternalCreditView,
  type GuardianSetupInput,
  type TalentPublicView,
  type UpdateTalentPrivacyInput,
  type UpdateTalentProfileInput,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { GuardianMinorsGuard } from "../guardian/guardian-minors.guard";
import { ReferralCodesService } from "../referral/referral-codes.service";
import { ReferralRedemptionService } from "../referral/referral-redemption.service";

import { TalentBlockService } from "./block/talent-block.service";
import { GuardianSetupService } from "./guardian-setup.service";
import { TalentService } from "./talent.service";

@RoleScope("TALENT")
@Controller({ path: "talents", version: "1" })
export class TalentController {
  private readonly log = new Logger(TalentController.name);

  constructor(
    private readonly talent: TalentService,
    private readonly blocks: TalentBlockService,
    private readonly referrals: ReferralRedemptionService,
    private readonly referralCodes: ReferralCodesService,
    // UX phase B7
    private readonly guardianSetup: GuardianSetupService,
  ) {}

  @Post("me")
  @Roles("TALENT")
  async createOwn(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateTalentProfileInputSchema))
    body: CreateTalentProfileInput,
  ): Promise<TalentPublicView> {
    // UX phase B7: a guardian account's profile comes from guardian setup.
    await this.guardianSetup.assertNotPendingGuardian(user.userId);
    // Talent referral program safety net (contract §4): with the switch on,
    // no redemption, no profile → REFERRAL_CODE_REQUIRED.
    await this.referrals.assertMayCreateTalentProfile(user.userId);
    const profile = await this.talent.createForUser(user.userId, body);
    // Every adult talent gets a personal code (minors none: ensure returns
    // null). Best effort: GET /me/referrals creates it lazily if this fails,
    // so the profile is never lost over it.
    await this.referralCodes
      .ensurePersonalCode(user.userId)
      .catch((err: unknown) =>
        this.log.warn(
          `Personal referral code not created for ${user.userId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
      );
    return this.talent.ownerView(profile);
  }

  /**
   * UX phase B7: a guardian account sets up its child's profile (switch on).
   * 201 when made, 200 for the same setup again.
   */
  @Post("me/guardian-setup")
  @Roles("TALENT")
  @UseGuards(GuardianMinorsGuard)
  async setupGuardian(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(GuardianSetupInputSchema))
    body: GuardianSetupInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TalentPublicView> {
    const { profile, created } = await this.guardianSetup.setup(
      user.userId,
      body,
    );
    if (!created) res.status(200);
    return this.talent.ownerView(profile);
  }

  @Get("me")
  @Roles("TALENT")
  async getOwn(@CurrentUser() user: AuthUser): Promise<TalentPublicView> {
    const profile = await this.talent.getOwn(user.userId);
    return this.talent.ownerView(profile);
  }

  @Patch("me")
  @Roles("TALENT")
  async updateOwn(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UpdateTalentProfileInputSchema))
    body: UpdateTalentProfileInput,
  ): Promise<TalentPublicView> {
    const profile = await this.talent.updateOwn(user.userId, body);
    return this.talent.ownerView(profile);
  }

  @Patch("me/privacy")
  @Roles("TALENT")
  async updatePrivacy(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UpdateTalentPrivacyInputSchema))
    body: UpdateTalentPrivacyInput,
  ): Promise<TalentPublicView> {
    const profile = await this.talent.updatePrivacy(user.userId, body);
    return this.talent.ownerView(profile);
  }

  /**
   * Round 4 set 3: block with an optional reason, note and report. Runs the
   * cascade on every block; answers 200 with what changed (was 204).
   */
  @Post("me/block")
  @Roles("TALENT")
  @HttpCode(200)
  block(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(BlockProducerInputSchema))
    body: BlockProducerInput,
  ): Promise<BlockProducerResult> {
    return this.blocks.block(user.userId, body);
  }

  /**
   * Round 4 simplification 02: the ACCEPTED bookings with this producer that
   * a block would cancel now (shoot not ended). The block sheet warns when
   * the list is not empty. An unknown producer is an empty list.
   */
  @Get("me/block-preview")
  @Roles("TALENT")
  blockPreview(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(BlockPreviewQuerySchema))
    query: BlockPreviewQuery,
  ): Promise<BlockPreviewResult> {
    return this.blocks.preview(user.userId, query.producerId);
  }

  /** N-07 Blocked accounts: the caller's own blocks, newest first. */
  @Get("me/blocks")
  @Roles("TALENT")
  async listBlocks(
    @CurrentUser() user: AuthUser,
  ): Promise<BlockedProducerList> {
    return this.talent.listBlockedProducers(user.userId);
  }

  @Post("me/external-credits")
  @Roles("TALENT")
  async addExternalCredit(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(ExternalCreditInputSchema))
    body: ExternalCreditInput,
  ): Promise<ExternalCreditView> {
    return this.talent.addExternalCredit(user.userId, body);
  }

  @Delete("me/external-credits/:id")
  @Roles("TALENT")
  @HttpCode(204)
  async deleteExternalCredit(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.talent.deleteExternalCredit(user.userId, id);
  }

  @Delete("me/block/:producerId")
  @Roles("TALENT")
  @HttpCode(204)
  async unblock(
    @CurrentUser() user: AuthUser,
    @Param("producerId") producerId: string,
  ): Promise<void> {
    await this.blocks.unblock(user.userId, producerId);
  }

  @Public()
  @Get(":id")
  async getById(
    @Param("id") id: string,
    @CurrentUser() viewer: AuthUser | undefined,
  ): Promise<TalentPublicView> {
    return this.talent.getPublicView(id, viewer);
  }
}
