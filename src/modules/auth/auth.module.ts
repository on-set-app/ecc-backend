import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";

import { AppConfigModule } from "../../config/config.module";
import { PrismaModule } from "../../infra/prisma/prisma.module";
import { RedisModule } from "../../infra/redis/redis.module";
import { UsersModule } from "../users/users.module";

import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { OtpService } from "./otp/otp.service";
import { SMS_PORT } from "./ports/sms.port";
import { StubSmsService } from "./sms/stub-sms.service";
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
    { provide: SMS_PORT, useExisting: StubSmsService },
  ],
  exports: [AuthService, TokenService],
})
export class AuthModule {}
