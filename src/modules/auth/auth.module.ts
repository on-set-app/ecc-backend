import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";

import { AppConfigModule } from "../../config/config.module";
import { AppConfigService } from "../../config/config.service";
import { PrismaModule } from "../../infra/prisma/prisma.module";
import { RedisModule } from "../../infra/redis/redis.module";
import { UsersModule } from "../users/users.module";

import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { OtpService } from "./otp/otp.service";
import { SMS_PORT } from "./ports/sms.port";
import { StubSmsService } from "./sms/stub-sms.service";
import { TwilioSmsService } from "./sms/twilio-sms.service";
import { TokenService } from "./tokens/token.service";

@Module({
  imports: [
    AppConfigModule,
    PrismaModule,
    RedisModule,
    JwtModule.register({}),
    UsersModule,
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    OtpService,
    TokenService,
    StubSmsService,
    TwilioSmsService,
    {
      provide: SMS_PORT,
      // Decision C: Twilio in staging/production, the logging stub in dev.
      // env.schema refuses the stub when NODE_ENV=production.
      inject: [AppConfigService, StubSmsService, TwilioSmsService],
      useFactory: (
        config: AppConfigService,
        stub: StubSmsService,
        twilio: TwilioSmsService,
      ) => (config.sms.provider === "twilio" ? twilio : stub),
    },
  ],
  exports: [AuthService, TokenService],
})
export class AuthModule {}
