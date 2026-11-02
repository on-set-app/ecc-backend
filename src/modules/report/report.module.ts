import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { ModerationModule } from "../moderation/moderation.module";

import { ReportAdminController } from "./report-admin.controller";
import { ReportController } from "./report.controller";
import { ReportRepository } from "./report.repository";
import { ReportService } from "./report.service";

@Module({
  imports: [PrismaModule, ModerationModule],
  controllers: [ReportController, ReportAdminController],
  providers: [ReportService, ReportRepository],
  exports: [ReportService],
})
export class ReportModule {}
