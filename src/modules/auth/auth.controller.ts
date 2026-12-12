import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Ip,
  Post,
  Req,
  UsePipes,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";

import {
  EmailStatusInput as EmailStatusInputSchema,
  OtpRequestInput as OtpRequestInputSchema,
  OtpVerifyInput as OtpVerifyInputSchema,
  RefreshInput as RefreshInputSchema,
  SetRoleInput as SetRoleInputSchema,
  type EmailStatusInput,
  type EmailStatusResult,
  type OtpRequestInput,
  type OtpVerifyInput,
  type RefreshInput,
  type SetRoleInput,
  type TokenPair,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { AuthService } from "./auth.service";

@RoleScope("AUTH")
@Controller({ path: "auth", version: "1" })
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  // Round 4 set 2 (§1.1): email-first sign-up — does this address already
  // have an account? 200 { exists }. Route-level backstop as on otp/request;
  // the real limits live in AuthService, in Postgres, in their own buckets:
  // EMAIL_STATUS_MAX_PER_HOUR per address, EMAIL_STATUS_MAX_PER_IP_PER_HOUR
  // per IP — over either, the same 429 as a throttled otp/request.
  @Public()
  @Post("email/status")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  @UsePipes(new ZodValidationPipe(EmailStatusInputSchema))
  async emailStatus(
    @Body() body: EmailStatusInput,
    @Ip() ip: string,
  ): Promise<EmailStatusResult> {
    return this.auth.emailStatus(body, { ip });
  }

  @Public()
  @Post("otp/request")
  @HttpCode(HttpStatus.NO_CONTENT)
  // Route-level backstop. The real limits live in OtpService, in Postgres:
  // OTP_MAX_PER_HOUR per address, OTP_MAX_PER_IP_PER_HOUR per IP, and the
  // OTP_RESEND_COOLDOWN_SECONDS between two codes to one address.
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  @UsePipes(new ZodValidationPipe(OtpRequestInputSchema))
  async requestOtp(
    @Body() body: OtpRequestInput,
    @Ip() ip: string,
  ): Promise<void> {
    await this.auth.requestOtp(body, { ip });
  }

  @Public()
  @Post("otp/verify")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  @UsePipes(new ZodValidationPipe(OtpVerifyInputSchema))
  async verifyOtp(
    @Body() body: OtpVerifyInput,
    @Req() req: Request,
    @Ip() ip: string,
  ): Promise<TokenPair> {
    return this.auth.verifyOtp(body, {
      userAgent: req.header("user-agent") ?? undefined,
      ip,
    });
  }

  @Post("role")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 3600_000 } })
  async setRole(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(SetRoleInputSchema)) body: SetRoleInput,
    @Req() req: Request,
    @Ip() ip: string,
  ): Promise<TokenPair> {
    return this.auth.setRole(user.userId, body, {
      userAgent: req.header("user-agent") ?? undefined,
      ip,
    });
  }

  @Public()
  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  @UsePipes(new ZodValidationPipe(RefreshInputSchema))
  async refresh(
    @Body() body: RefreshInput,
    @Req() req: Request,
    @Ip() ip: string,
  ): Promise<TokenPair> {
    return this.auth.refresh(body, {
      userAgent: req.header("user-agent") ?? undefined,
      ip,
    });
  }
}
