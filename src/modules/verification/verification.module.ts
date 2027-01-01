import { Module } from "@nestjs/common";

import { R2Module } from "../../infra/media/r2.module";
import { PrismaModule } from "../../infra/prisma/prisma.module";
import { UsersModule } from "../users/users.module";

import { ProducerVerificationExpiryCron } from "./producer-verification-expiry.cron";
import { ProducerVerificationService } from "./producer-verification.service";
import { VerificationAdminController } from "./verification-admin.controller";
import { VerificationRetentionCron } from "./verification-retention.cron";
import { VerificationController } from "./verification.controller";
import { VerificationRepository } from "./verification.repository";
import { VerificationService } from "./verification.service";

import { DiditClient } from "./didit.client";
import { DiditService } from "./didit.service";
import { DiditController, DiditWebhookController } from "./didit.controller";

@Module({
  // Update 5: UsersModule for the account erase the hourly job also runs.
  imports: [PrismaModule, R2Module, UsersModule],
  controllers: [
    VerificationController,
    VerificationAdminController,
    DiditController,
    DiditWebhookController,
  ],
  providers: [
    DiditClient,
    DiditService,
    VerificationService,
    VerificationRepository,
    VerificationRetentionCron,
    ProducerVerificationService,
    ProducerVerificationExpiryCron,
  ],
  exports: [
    VerificationService,
    VerificationRetentionCron,
    ProducerVerificationService,
    ProducerVerificationExpiryCron,
  ],
})
export class VerificationModule {}
