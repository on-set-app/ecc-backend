import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import { CreditsRepository } from "./credits.repository";
import { CreditsService } from "./credits.service";

@Module({
  imports: [PrismaModule],
  providers: [CreditsService, CreditsRepository],
  exports: [CreditsService],
})
export class CreditsModule {}
