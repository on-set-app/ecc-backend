import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";

import {
  AdminLoginInput as AdminLoginInputSchema,
  RefreshInput as RefreshInputSchema,
  type AdminLoginInput,
  type AdminMeView,
  type RefreshInput,
  type TokenPair,
} from "@shared";

import { AuditCtx } from "../../../common/decorators/audit-context.decorator";
import {
  CurrentUser,
  type AuthUser,
} from "../../../common/decorators/current-user.decorator";
import { Public } from "../../../common/decorators/public.decorator";
import { RoleScope } from "../../../common/decorators/role-scope.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../../common/pipes/zod-validation.pipe";
import type { AuditRequestContext } from "../../../infra/audit/audit.service";

import { AdminAuthService } from "./admin-auth.service";

// =============================================================================
// AdminAuthController — the back-office's own auth surface.
// -----------------------------------------------------------------------------
//   POST /v1/admin/auth/login     email + password → TokenPair (admin TTLs)
//   POST /v1/admin/auth/refresh   rotates ADMIN refresh tokens only
//   POST /v1/admin/auth/logout    revokes the refresh family
//   GET  /v1/admin/auth/me        who am I (cold-start identity)
//
// Nothing here is shared with the mobile app. Login/refresh/logout are
// public (no access token yet) but tightly throttled; every attempt is
// audited in the service.
// =============================================================================
const LOGIN_ATTEMPTS_PER_15_MIN = 10;
const FIFTEEN_MINUTES_MS = 15 * 60_000;
const REFRESH_PER_HOUR = 120;
const ONE_HOUR_MS = 3_600_000;

@RoleScope("ADMIN")
@Controller({ path: "admin/auth", version: "1" })
export class AdminAuthController {
  constructor(private readonly adminAuth: AdminAuthService) {}

  @Public()
  @RoleScope("PUBLIC")
  @Post("login")
  @HttpCode(HttpStatus.OK)
  @Throttle({
    default: { limit: LOGIN_ATTEMPTS_PER_15_MIN, ttl: FIFTEEN_MINUTES_MS },
  })
  async login(
    @Body(new ZodValidationPipe(AdminLoginInputSchema)) body: AdminLoginInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<TokenPair> {
    return this.adminAuth.login(body, ctx);
  }

  @Public()
  @RoleScope("PUBLIC")
  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: REFRESH_PER_HOUR, ttl: ONE_HOUR_MS } })
  async refresh(
    @Body(new ZodValidationPipe(RefreshInputSchema)) body: RefreshInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<TokenPair> {
    return this.adminAuth.refresh(body, ctx);
  }

  @Public()
  @RoleScope("PUBLIC")
  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: REFRESH_PER_HOUR, ttl: ONE_HOUR_MS } })
  async logout(
    @Body(new ZodValidationPipe(RefreshInputSchema)) body: RefreshInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<void> {
    await this.adminAuth.logout(body, ctx);
  }

  @Get("me")
  @Roles("ADMIN")
  async me(@CurrentUser() admin: AuthUser): Promise<AdminMeView> {
    return this.adminAuth.me(admin.userId);
  }
}
