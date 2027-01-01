import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
} from "@nestjs/common";
import { z } from "zod";

import { RecordConsentInput, UpdateMeInput, type SessionUser } from "@shared";

import { AuditCtx } from "../../common/decorators/audit-context.decorator";
import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ReauthRequiredError } from "../../common/errors/domain-errors";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { AppConfigService } from "../../config/config.service";
import {
  AuditService,
  type AuditRequestContext,
} from "../../infra/audit/audit.service";

import { UsersService, type ConsentDocAcceptance } from "./users.service";

// Sprint 6 polish: Mobile syncs the active i18n language so notifications
// + system messages render in the user's actual app language. Default
// User.locale was 'ar' — but a user who runs the app in English saw
// system messages in Arabic. Mobile calls this on session hydrate.
const SetLocaleInput = z.object({
  locale: z.enum(["en", "ar"]),
});
type SetLocaleInput = z.infer<typeof SetLocaleInput>;

@RoleScope("AUTH")
@Controller({ path: "me", version: "1" })
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  // UX phase B1: the signed-in account, as TokenPair.user describes it.
  @Get()
  async me(@CurrentUser() user: AuthUser): Promise<SessionUser> {
    return this.users.me(user.userId);
  }

  // The older app's "delete my account", without a confirmation: the same
  // lock and 30-day hold as POST /v1/me/deletion (204, no body). Update 5:
  // refused with 403 REAUTH_REQUIRED once ACCOUNT_DELETE_REQUIRE_REAUTH is
  // on.
  @Delete()
  @HttpCode(204)
  async deleteOwnAccount(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<void> {
    if (this.config.accountDeletion.requireReauth) {
      throw new ReauthRequiredError();
    }
    await this.users.softDeleteAccount(user.userId);
    // Q1.9 (QA F-23): locking an account is a moderation-grade event.
    await this.audit.log(
      user.userId,
      "user.self_delete",
      "user",
      user.userId,
      undefined,
      ctx,
    );
  }

  // Re-consent / legal-screen accept path (ON-SET Phase 3). The signup
  // funnel itself writes consent atomically inside POST /auth/otp/verify;
  // this endpoint covers version-bump re-acceptance for signed-in users.
  @Post("consents")
  @HttpCode(204)
  async recordConsent(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(RecordConsentInput)) body: RecordConsentInput,
  ): Promise<void> {
    const docs: ConsentDocAcceptance[] = [];
    if (body.termsVersion !== undefined) {
      docs.push({ doc: "TERMS", version: body.termsVersion });
    }
    if (body.privacyVersion !== undefined) {
      docs.push({ doc: "PRIVACY", version: body.privacyVersion });
    }
    await this.users.recordConsent(user.userId, docs, body.locale);
  }

  // Round 4: the name step of the password and Apple/Google sign-ups
  // (docs/round-4/AUTH-CONTRACT.md). Same rule as otp/verify's signup block:
  // SafeNameField(2, 120). Answers the stored name. A write, so a suspended
  // account is refused (SuspensionGuard).
  @Patch()
  @HttpCode(200)
  async updateMe(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UpdateMeInput)) body: UpdateMeInput,
  ): Promise<{ fullName: string }> {
    await this.users.setFullName(user.userId, body.fullName);
    return { fullName: body.fullName };
  }

  @Patch("locale")
  @HttpCode(200)
  async setLocale(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(SetLocaleInput)) body: SetLocaleInput,
  ): Promise<{ locale: "en" | "ar" }> {
    await this.users.setLocale(user.userId, body.locale);
    return { locale: body.locale };
  }
}
