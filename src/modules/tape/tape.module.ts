import { Module } from "@nestjs/common";

import { R2Module } from "../../infra/media/r2.module";
import { PrismaModule } from "../../infra/prisma/prisma.module";
import { ProducerModule } from "../producer/producer.module";
import { TalentModule } from "../talent/talent.module";

import { TapeRetentionCron } from "./tape-retention.cron";
import { TapeController } from "./tape.controller";
import { TapeRequestRepository } from "./tape.repository";
import { TapeService } from "./tape.service";

@Module({
  imports: [PrismaModule, R2Module, ProducerModule, TalentModule],
  controllers: [TapeController],
  providers: [TapeService, TapeRequestRepository, TapeRetentionCron],
  exports: [TapeService, TapeRetentionCron],
})
export class TapeModule {}
