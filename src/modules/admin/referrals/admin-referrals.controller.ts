import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";

import {
  AdminCreateReferralCodeInput as AdminCreateReferralCodeInputSchema,
  AdminReferralCodeListQuery as AdminReferralCodeListQuerySchema,
  AdminReferralRedemptionListQuery as AdminReferralRedemptionListQuerySchema,
  AdminRevokeReferralCodeInput as AdminRevokeReferralCodeInputSchema,
  AdminSeatGrantInput as AdminSeatGrantInputSchema,
  AdminUpdateReferralCodeInput as AdminUpdateReferralCodeInputSchema,
  UpdateSignupConfigInput as UpdateSignupConfigInputSchema,
  type AdminCreateReferralCodeInput,
  type AdminReferralCode,
  type AdminReferralCodeList,
  type AdminReferralCodeListQuery,
  type AdminReferralRedemptionList,
  type AdminReferralRedemptionListQuery,
  type AdminReferralUserView,
  type AdminRevokeReferralCodeInput,
  type AdminRevokeReferralCodeResult,
  type AdminSeatGrantInput,
  type AdminSeatGrantResult,
  type AdminUpdateReferralCodeInput,
  type SignupConfig,
  type UpdateSignupConfigInput,
} from "@shared";

import { AuditCtx } from "../../../common/decorators/audit-context.decorator";
import {
  CurrentUser,
  type AuthUser,
} from "../../../common/decorators/current-user.decorator";
import { RoleScope } from "../../../common/decorators/role-scope.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../../common/pipes/zod-validation.pipe";
import {
  AuditService,
  type AuditRequestContext,
} from "../../../infra/audit/audit.service";
import { ReferralSettingsService } from "../../referral/referral-settings.service";

import { AdminReferralActionsService } from "./admin-referral-actions.service";
import { AdminReferralCodesService } from "./admin-referral-codes.service";

const SUBJECT_CODE = "referral_code";
const SUBJECT_SETTING = "app_setting";
const SUBJECT_USER = "user";
const ALL_TALENTS_SUBJECT_ID = "all-talents";

// =============================================================================
// Talent referral program back office (contract §7). Every write is audited;
// so are the per-user view and a code's redemptions (they show emails).
//
//   GET  /v1/admin/referrals/settings              the sign-up switch
//   PUT  /v1/admin/referrals/settings              partial update
//   GET  /v1/admin/referrals/codes                 ?kind&status&q&cursor&limit
//   POST /v1/admin/referrals/codes                 new CAMPAIGN code
//   GET  /v1/admin/referrals/codes/:id             one code, same shape as a list item
//   PATCH /v1/admin/referrals/codes/:id            personal: status, maxUses only
//   GET  /v1/admin/referrals/codes/:id/redemptions ?cursor&limit
//   POST /v1/admin/referrals/codes/:id/revoke      optional suspension of joiners,
//                                                  ≤ 500 per call; call again to continue
//   POST /v1/admin/referrals/seat-grants           one talent or all talents
//   GET  /v1/admin/referrals/users/:userId         code, referred by, invitees
// =============================================================================
@RoleScope("ADMIN")
@Controller({ path: "admin/referrals", version: "1" })
@Roles("ADMIN")
export class AdminReferralsController {
  constructor(
    private readonly settings: ReferralSettingsService,
    private readonly codes: AdminReferralCodesService,
    private readonly actions: AdminReferralActionsService,
    private readonly audit: AuditService,
  ) {}

  @Get("settings")
  async getSettings(): Promise<SignupConfig> {
    return this.settings.get();
  }

  @Put("settings")
  async putSettings(
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(UpdateSignupConfigInputSchema))
    body: UpdateSignupConfigInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SignupConfig> {
    const next = await this.settings.update(body, admin.userId);
    await this.audit.log(
      admin.userId,
      "admin.referral_settings_update",
      SUBJECT_SETTING,
      "referrals",
      { ...body },
      ctx,
    );
    return next;
  }

  @Get("codes")
  async listCodes(
    @Query(new ZodValidationPipe(AdminReferralCodeListQuerySchema))
    query: AdminReferralCodeListQuery,
  ): Promise<AdminReferralCodeList> {
    return this.codes.list(query);
  }

  @Post("codes")
  async createCode(
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(AdminCreateReferralCodeInputSchema))
    body: AdminCreateReferralCodeInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<AdminReferralCode> {
    const code = await this.codes.create(body, admin.userId);
    await this.audit.log(
      admin.userId,
      "admin.referral_code_create",
      SUBJECT_CODE,
      code.id,
      { code: code.code, label: code.label, maxUses: code.maxUses },
      ctx,
    );
    return code;
  }

  @Get("codes/:id")
  async getCode(@Param("id") id: string): Promise<AdminReferralCode> {
    return this.codes.get(id);
  }

  @Patch("codes/:id")
  async updateCode(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(AdminUpdateReferralCodeInputSchema))
    body: AdminUpdateReferralCodeInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<AdminReferralCode> {
    const code = await this.codes.update(id, body);
    await this.audit.log(
      admin.userId,
      "admin.referral_code_update",
      SUBJECT_CODE,
      id,
      { ...body },
      ctx,
    );
    return code;
  }

  @Get("codes/:id/redemptions")
  async redemptions(
    @Param("id") id: string,
    @Query(new ZodValidationPipe(AdminReferralRedemptionListQuerySchema))
    query: AdminReferralRedemptionListQuery,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<AdminReferralRedemptionList> {
    const list = await this.codes.redemptions(id, query);
    // It shows the joiners' emails: audited like the per-user view.
    await this.audit.log(
      admin.userId,
      "admin.referral_redemptions_viewed",
      SUBJECT_CODE,
      id,
      { cursor: query.cursor ?? null, count: list.items.length },
      ctx,
    );
    return list;
  }

  @Post("codes/:id/revoke")
  @HttpCode(200)
  async revoke(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(AdminRevokeReferralCodeInputSchema))
    body: AdminRevokeReferralCodeInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<AdminRevokeReferralCodeResult> {
    // Each suspended user's admin.user_suspend row is written by revoke,
    // right after that user's suspension.
    const { code, suspended, remaining } = await this.actions.revoke(
      id,
      admin.userId,
      body,
      ctx,
    );
    await this.audit.log(
      admin.userId,
      "admin.referral_code_revoke",
      SUBJECT_CODE,
      id,
      {
        reason: body.reason,
        suspendUsers: body.suspendUsers,
        suspended,
        remaining,
      },
      ctx,
    );
    return { code, suspended, remaining };
  }

  @Post("seat-grants")
  @HttpCode(200)
  async grantSeats(
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(AdminSeatGrantInputSchema))
    body: AdminSeatGrantInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<AdminSeatGrantResult> {
    const codesUpdated = await this.actions.grantSeats(body);
    await this.audit.log(
      admin.userId,
      "admin.referral_seat_grant",
      SUBJECT_USER,
      body.userId ?? ALL_TALENTS_SUBJECT_ID,
      { seats: body.seats, allTalents: body.allTalents === true, codesUpdated },
      ctx,
    );
    return { codesUpdated };
  }

  @Get("users/:userId")
  async userView(
    @Param("userId") userId: string,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<AdminReferralUserView> {
    const view = await this.codes.userView(userId);
    await this.audit.log(
      admin.userId,
      "admin.referral_user_viewed",
      SUBJECT_USER,
      userId,
      {},
      ctx,
    );
    return view;
  }
}
