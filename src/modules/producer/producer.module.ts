import { Module } from "@nestjs/common";

import { R2Module } from "../../infra/media/r2.module";
import { PrismaModule } from "../../infra/prisma/prisma.module";
import { ProducerAccountTypeModule } from "../producer-account-type/producer-account-type.module";
import { VerificationModule } from "../verification/verification.module";

import { ProducerController } from "./producer.controller";
import { ProducerRepository } from "./producer.repository";
import { ProducerService } from "./producer.service";

@Module({
  // ProducerAccountTypeModule (round 4 set 3) also serves
  // GET /v1/taxonomy/producer-account-types.
  imports: [
    PrismaModule,
    R2Module,
    VerificationModule,
    ProducerAccountTypeModule,
  ],
  controllers: [ProducerController],
  providers: [ProducerService, ProducerRepository],
  exports: [ProducerService, ProducerRepository],
})
export class ProducerModule {}
