import { Module } from "@nestjs/common";

import { R2Module } from "../../infra/media/r2.module";
import { PrismaModule } from "../../infra/prisma/prisma.module";

import { VerificationAdminController } from "./verification-admin.controller";
import { VerificationRetentionCron } from "./verification-retention.cron";
import { VerificationController } from "./verification.controller";
import { VerificationRepository } from "./verification.repository";
import { VerificationService } from "./verification.service";

@Module({
  imports: [PrismaModule, R2Module],
  controllers: [VerificationController, VerificationAdminController],
  providers: [
    VerificationService,
    VerificationRepository,
    VerificationRetentionCron,
  ],
  exports: [VerificationService, VerificationRetentionCron],
})
export class VerificationModule {}
