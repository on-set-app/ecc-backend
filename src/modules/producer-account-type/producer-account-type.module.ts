import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import { ProducerAccountTypeController } from "./producer-account-type.controller";
import { ProducerAccountTypeRepository } from "./producer-account-type.repository";
import { ProducerAccountTypeService } from "./producer-account-type.service";
import { ProducerAccountTypeValidator } from "./producer-account-type.validator";

/**
 * Round 4 set 3: the live producer account types — public read plus the
 * cached service that producer-profile validation reads. Admin CRUD lives in
 * admin/producer-account-type.
 */
@Module({
  imports: [PrismaModule],
  controllers: [ProducerAccountTypeController],
  providers: [
    ProducerAccountTypeRepository,
    ProducerAccountTypeService,
    ProducerAccountTypeValidator,
  ],
  exports: [
    ProducerAccountTypeRepository,
    ProducerAccountTypeService,
    ProducerAccountTypeValidator,
  ],
})
export class ProducerAccountTypeModule {}
