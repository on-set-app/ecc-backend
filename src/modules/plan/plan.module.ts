import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import { PlanController } from "./plan.controller";
import { PlanRepository } from "./plan.repository";
import { PlanService } from "./plan.service";

// UX phase B4: the account plan (FREE / PRO), no payment.
@Module({
  imports: [PrismaModule],
  controllers: [PlanController],
  providers: [PlanService, PlanRepository],
})
export class PlanModule {}
