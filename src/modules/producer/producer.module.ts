import { Module } from "@nestjs/common";

import { R2Module } from "../../infra/media/r2.module";
import { PrismaModule } from "../../infra/prisma/prisma.module";
import { VerificationModule } from "../verification/verification.module";

import { ProducerController } from "./producer.controller";
import { ProducerRepository } from "./producer.repository";
import { ProducerService } from "./producer.service";

@Module({
  imports: [PrismaModule, R2Module, VerificationModule],
  controllers: [ProducerController],
  providers: [ProducerService, ProducerRepository],
  exports: [ProducerService, ProducerRepository],
})
export class ProducerModule {}
