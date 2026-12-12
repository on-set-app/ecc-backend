import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { TalentModule } from "../talent/talent.module";

import { AvailabilityController } from "./availability.controller";
import { AvailabilityRepository } from "./availability.repository";
import { AvailabilityService } from "./availability.service";

// =============================================================================
// AvailabilityModule — ON-SET Phase 8.
// -----------------------------------------------------------------------------
// Owns the talent's calendar. Round 4 set 2 removed the conflict checker that
// was built on it; nothing outside this module reads the calendar.
// =============================================================================
@Module({
  imports: [PrismaModule, TalentModule],
  controllers: [AvailabilityController],
  providers: [AvailabilityService, AvailabilityRepository],
})
export class AvailabilityModule {}
