import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { PushModule } from "../push/push.module";

import { NotificationController } from "./notification.controller";
import { NotificationListener } from "./notification.listener";
import { NotificationRepository } from "./notification.repository";
import { NotificationSender } from "./notification.sender";
import { NotificationService } from "./notification.service";

// =============================================================================
// NotificationModule — Sprint 5 wiring.
// -----------------------------------------------------------------------------
// Self-contained: depends only on PrismaModule. Subscribes to the
// EventEmitter2 bus (registered globally in AppModule), so it can read
// any domain event without explicit cross-module imports.
//
// NotificationService is exported so future modules (e.g. push delivery
// in Sprint 6) can reuse the same record() entrypoint instead of writing
// directly to the repository.
// =============================================================================

@Module({
  imports: [PrismaModule, PushModule],
  controllers: [NotificationController],
  providers: [
    NotificationService,
    NotificationRepository,
    NotificationListener,
    NotificationSender,
  ],
  exports: [NotificationService, NotificationSender],
})
export class NotificationModule {}
