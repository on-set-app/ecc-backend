import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";

import { AppConfigModule } from "../../config/config.module";
import { AppConfigService } from "../../config/config.service";
import { PrismaModule } from "../../infra/prisma/prisma.module";
import { ReferralModule } from "../referral/referral.module";
import { UsersModule } from "../users/users.module";

import { AccountCodeService } from "./account-code/account-code.service";
import { EmailVerificationService } from "./account-code/email-verification.service";
import { AuthRateLimitSweepCron } from "./auth-rate-limit-sweep.cron";
import { AccountDeletionController } from "./account-deletion/account-deletion.controller";
import { AccountDeletionService } from "./account-deletion/account-deletion.service";
import { AppleModule } from "./apple/apple.module";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { OtpService } from "./otp/otp.service";
import { LogEmailService } from "./email/log-email.service";
import { ResendEmailService } from "./email/resend-email.service";
import { PasswordAuthService } from "./password/password-auth.service";
import { PasswordHasher } from "./password/password-hasher";
import { EMAIL_PORT } from "./ports/email.port";
import { HttpJwksFetcher } from "./social/http-jwks-fetcher";
import { JwksCache } from "./social/jwks-cache";
import { JWKS_FETCHER } from "./social/jwks.port";
import { SocialAuthService } from "./social/social-auth.service";
import { SocialTokenVerifier } from "./social/social-token-verifier";
import { TokenService } from "./tokens/token.service";

@Module({
  imports: [
    AppConfigModule,
    PrismaModule,
    JwtModule.register({}),
    UsersModule,
    ReferralModule,
    // Sign in with Apple disconnect (SocialAuthService keeps the token).
    AppleModule,
  ],
  controllers: [AuthController, AccountDeletionController],
  providers: [
    AuthService,
    // Update 5: deleting an account with a confirmation.
    AccountDeletionService,
    AuthRateLimitSweepCron,
    OtpService,
    TokenService,
    LogEmailService,
    ResendEmailService,
    // Round 4: password and Apple/Google sign-in (AUTH-CONTRACT.md).
    PasswordAuthService,
    PasswordHasher,
    SocialAuthService,
    SocialTokenVerifier,
    JwksCache,
    // UX phase B1: 6-digit reset and email-verification codes.
    AccountCodeService,
    EmailVerificationService,
    // The providers' published keys over HTTPS; tests bind a local stub.
    { provide: JWKS_FETCHER, useClass: HttpJwksFetcher },
    {
      provide: EMAIL_PORT,
      // Resend when RESEND_API_KEY is set, the logging adapter otherwise.
      // env.schema refuses a missing key when NODE_ENV=production.
      inject: [AppConfigService, LogEmailService, ResendEmailService],
      useFactory: (
        config: AppConfigService,
        log: LogEmailService,
        resend: ResendEmailService,
      ) => (config.email.provider === "resend" ? resend : log),
    },
  ],
  exports: [
    AuthService,
    TokenService,
    AuthRateLimitSweepCron,
    // UX phase B6: the project team invite email (ProjectTeamModule).
    EMAIL_PORT,
  ],
})
export class AuthModule {}
