import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { AvailabilityModule } from "../availability/availability.module";
import { TalentModule } from "../talent/talent.module";

import { HubController } from "./hub.controller";
import { HubRepository } from "./hub.repository";
import { HubService } from "./hub.service";

// =============================================================================
// HubModule — the talent home screen aggregate (ON-SET Phase 8).
// -----------------------------------------------------------------------------
// AvailabilityModule supplies ConflictService so the invitation cards carry
// their conflict flag from the same checker every other surface uses.
// =============================================================================
@Module({
  imports: [PrismaModule, TalentModule, AvailabilityModule],
  controllers: [HubController],
  providers: [HubService, HubRepository],
})
export class HubModule {}
