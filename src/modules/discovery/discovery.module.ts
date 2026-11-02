import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { AvailabilityModule } from "../availability/availability.module";
import { TalentModule } from "../talent/talent.module";

import { DiscoveryController } from "./discovery.controller";
import { DiscoveryRepository } from "./discovery.repository";
import { DiscoveryService } from "./discovery.service";
import { RoleMatchListener } from "./role-match.listener";
import { SavedRoleDeadlineCron } from "./saved-role-deadline.cron";

// =============================================================================
// DiscoveryModule — talent-side role browse (Sprint 5).
// -----------------------------------------------------------------------------
// TalentModule is imported so DiscoveryService can resolve TalentRepository
// to look up the actor's TalentProfile id (needed to join myApplicationStatus
// onto each DiscoverRoleView).
// =============================================================================
@Module({
  imports: [PrismaModule, TalentModule, AvailabilityModule],
  controllers: [DiscoveryController],
  providers: [
    DiscoveryService,
    DiscoveryRepository,
    RoleMatchListener,
    // ON-SET Phase 7: hourly saved-call deadline reminder.
    SavedRoleDeadlineCron,
  ],
  exports: [DiscoveryService, SavedRoleDeadlineCron],
})
export class DiscoveryModule {}
