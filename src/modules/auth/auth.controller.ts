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
  AppleSignInInput as AppleSignInInputSchema,
  EmailStatusInput as EmailStatusInputSchema,
  EmailVerifyInput as EmailVerifyInputSchema,
  GoogleSignInInput as GoogleSignInInputSchema,
  OtpRequestInput as OtpRequestInputSchema,
  OtpVerifyInput as OtpVerifyInputSchema,
  PasswordForgotInput as PasswordForgotInputSchema,
  PasswordLoginInput as PasswordLoginInputSchema,
  PasswordResetInput as PasswordResetInputSchema,
  PasswordSignupInput as PasswordSignupInputSchema,
  RefreshInput as RefreshInputSchema,
  SetAccountTypeInput as SetAccountTypeInputSchema,
  SetRoleInput as SetRoleInputSchema,
  type AppleSignInInput,
  type EmailStatusInput,
  type EmailStatusResult,
  type EmailVerifyInput,
  type EmailVerifyResult,
  type GoogleSignInInput,
  type OtpRequestInput,
  type OtpVerifyInput,
  type PasswordForgotInput,
  type PasswordLoginInput,
  type PasswordResetInput,
  type PasswordSignupInput,
  type RefreshInput,
  type SetAccountTypeInput,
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

import { EmailVerificationService } from "./account-code/email-verification.service";
import { AuthService, type AuthContext } from "./auth.service";
import { PasswordAuthService } from "./password/password-auth.service";
import { SocialAuthService } from "./social/social-auth.service";

function contextOf(req: Request, ip: string): AuthContext {
  return { userAgent: req.header("user-agent") ?? undefined, ip };
}

@RoleScope("AUTH")
@Controller({ path: "auth", version: "1" })
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly passwords: PasswordAuthService,
    private readonly social: SocialAuthService,
    private readonly emailVerification: EmailVerificationService,
  ) {}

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

  // ---------------------------------------------------------------------------
  // Round 4: email + password, Apple and Google (docs/round-4/AUTH-CONTRACT.md).
  // Each answers the TokenPair of otp/verify with isNewAccount. The route
  // throttle is a backstop; the real limits live in Postgres (AuthRateLimit,
  // password.constants.ts), with the same 429 as otp/request.
  // ---------------------------------------------------------------------------

  @Public()
  @Post("password/signup")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  @UsePipes(new ZodValidationPipe(PasswordSignupInputSchema))
  async passwordSignup(
    @Body() body: PasswordSignupInput,
    @Req() req: Request,
    @Ip() ip: string,
  ): Promise<TokenPair> {
    return this.passwords.signup(body, contextOf(req, ip));
  }

  @Public()
  @Post("password/login")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  @UsePipes(new ZodValidationPipe(PasswordLoginInputSchema))
  async passwordLogin(
    @Body() body: PasswordLoginInput,
    @Req() req: Request,
    @Ip() ip: string,
  ): Promise<TokenPair> {
    return this.passwords.login(body, contextOf(req, ip));
  }

  @Public()
  @Post("password/forgot")
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  @UsePipes(new ZodValidationPipe(PasswordForgotInputSchema))
  async passwordForgot(
    @Body() body: PasswordForgotInput,
    @Req() req: Request,
    @Ip() ip: string,
  ): Promise<void> {
    await this.passwords.forgot(body, contextOf(req, ip));
  }

  // UX phase B1: { email, code, newPassword }; the link shape { token,
  // password } still works for links emailed before codes, until they expire.
  @Public()
  @Post("password/reset")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  @UsePipes(new ZodValidationPipe(PasswordResetInputSchema))
  async passwordReset(
    @Body() body: PasswordResetInput,
    @Req() req: Request,
    @Ip() ip: string,
  ): Promise<TokenPair> {
    return this.passwords.reset(body, contextOf(req, ip));
  }

  @Public()
  @Post("apple")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  @UsePipes(new ZodValidationPipe(AppleSignInInputSchema))
  async apple(
    @Body() body: AppleSignInInput,
    @Req() req: Request,
    @Ip() ip: string,
  ): Promise<TokenPair> {
    return this.social.apple(body, contextOf(req, ip));
  }

  @Public()
  @Post("google")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  @UsePipes(new ZodValidationPipe(GoogleSignInInputSchema))
  async google(
    @Body() body: GoogleSignInInput,
    @Req() req: Request,
    @Ip() ip: string,
  ): Promise<TokenPair> {
    return this.social.google(body, contextOf(req, ip));
  }

  // ---------------------------------------------------------------------------
  // UX phase B1 (docs/ux-phase/B1-sign-in.md): signed in, any mobile account
  // (one with no type yet included). The real limits live in Postgres.
  // ---------------------------------------------------------------------------

  // The type an account created without one chooses, once: TokenPair with
  // fresh tokens (the old access token still says "no type").
  @Post("account-type")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 3600_000 } })
  async setAccountType(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(SetAccountTypeInputSchema))
    body: SetAccountTypeInput,
    @Req() req: Request,
    @Ip() ip: string,
  ): Promise<TokenPair> {
    return this.auth.setAccountType(user.userId, body, contextOf(req, ip));
  }

  // Email a 6-digit code to the account's address.
  @Post("email/verify/send")
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  async sendEmailVerification(
    @CurrentUser() user: AuthUser,
    @Ip() ip: string,
  ): Promise<void> {
    await this.emailVerification.send(user.userId, { ip });
  }

  @Post("email/verify")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 3600_000 } })
  async verifyEmail(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(EmailVerifyInputSchema)) body: EmailVerifyInput,
    @Req() req: Request,
    @Ip() ip: string,
  ): Promise<EmailVerifyResult> {
    return this.emailVerification.check(
      user.userId,
      body.code,
      contextOf(req, ip),
    );
  }
}
