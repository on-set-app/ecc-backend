import { Module } from "@nestjs/common";

import { PrismaModule } from "../../../infra/prisma/prisma.module";
import { ProducerAccountTypeModule } from "../../producer-account-type/producer-account-type.module";

import { AdminProducerAccountTypeController } from "./admin-producer-account-type.controller";
import { ProducerAccountTypeAdminService } from "./producer-account-type-admin.service";
import { ProducerAccountTypeWriteRepository } from "./producer-account-type-write.repository";

/** Round 4 set 3: /v1/admin/producer-account-types/** (part of AdminModule). */
@Module({
  imports: [PrismaModule, ProducerAccountTypeModule],
  controllers: [AdminProducerAccountTypeController],
  providers: [
    ProducerAccountTypeWriteRepository,
    ProducerAccountTypeAdminService,
  ],
})
export class AdminProducerAccountTypeModule {}
