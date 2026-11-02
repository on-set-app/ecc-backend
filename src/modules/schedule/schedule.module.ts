import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import { ScheduleCron } from "./schedule.cron";
import { ScheduleRepository } from "./schedule.repository";
import { ScheduleService } from "./schedule.service";

// =============================================================================
// ScheduleModule — scheduled notifications (ON-SET Phase 8).
// -----------------------------------------------------------------------------
// No controllers: nothing here is reachable over HTTP. The sweeps emit
// events; NotificationModule's listener turns them into bell rows and pushes,
// exactly as it does for every user-triggered notification. That indirection
// is what keeps the copy, the locale lookup and the priority classification
// in one place rather than duplicated per cron.
// =============================================================================
@Module({
  imports: [PrismaModule],
  providers: [ScheduleService, ScheduleRepository, ScheduleCron],
  exports: [ScheduleService, ScheduleCron],
})
export class ScheduleModule {}
