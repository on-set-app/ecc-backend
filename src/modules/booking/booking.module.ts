import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { ProducerModule } from "../producer/producer.module";
import { ProjectAccessModule } from "../project-team/project-access.module";
import { TalentModule } from "../talent/talent.module";

import { BookingAutoCompleteCron } from "./booking-auto-complete.cron";
import { BookingProducerController } from "./booking-producer.controller";
import { BookingController } from "./booking.controller";
import { BookingRepository } from "./booking.repository";
import { BookingService } from "./booking.service";

// =============================================================================
// BookingModule — Sprint 5 wiring.
// -----------------------------------------------------------------------------
// Cross-module deps:
//   - TalentModule    → TalentRepository for findByUserId/findById
//   - ProducerModule  → ProducerRepository for findByUserId/findById
//
// We deliberately do NOT depend on ApplicationModule. The application is
// read directly via Prisma (BookingRepository.findApplicationForIssue) to
// keep the dependency graph linear and avoid a circular import — the
// application module doesn't know booking exists, only booking knows
// applications.
//
// Notification listener subscribes to booking events via EventEmitter2,
// which is global (registered in AppModule). The listener lives in
// NotificationModule, not here, so notifications stay independently
// testable and turn-off-able if push delivery ever needs to be skipped.
// =============================================================================

@Module({
  imports: [
    PrismaModule,
    TalentModule,
    ProducerModule,
    // UX phase B6: the team permission check.
    ProjectAccessModule,
  ],
  controllers: [BookingController, BookingProducerController],
  providers: [BookingService, BookingRepository, BookingAutoCompleteCron],
  exports: [BookingService, BookingAutoCompleteCron],
})
export class BookingModule {}
