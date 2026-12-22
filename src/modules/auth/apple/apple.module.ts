import { Module } from "@nestjs/common";

import { PrismaModule } from "../../../infra/prisma/prisma.module";

import { AppleRevocationService } from "./apple-revocation.service";
import { AppleTokenClient } from "./apple-token-client";

/** Sign in with Apple disconnect: AuthModule and UsersModule import it. */
@Module({
  imports: [PrismaModule],
  providers: [AppleTokenClient, AppleRevocationService],
  exports: [AppleRevocationService],
})
export class AppleModule {}
