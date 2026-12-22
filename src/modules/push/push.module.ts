import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import { BadgeRepository } from "./badge.repository";
import { DeviceTokenRepository } from "./device-token.repository";
import { NotificationSettingsController } from "./notification-settings.controller";
import { NotificationSettingsRepository } from "./notification-settings.repository";
import { PushController } from "./push.controller";
import { PushService } from "./push.service";

// =============================================================================
// PushModule — Sprint 7 push delivery.
// -----------------------------------------------------------------------------
// Self-contained: PrismaModule for the device-token repo, no other
// cross-module deps. Exports PushService so NotificationModule can
// inject it from the listener and fan out side-by-side with the
// in-app bell write.
//
// Round 4 C1: BadgeRepository (the app-icon number) lives here because every
// push carries it, and is exported so NotificationService serves the same
// number on GET /v1/notifications/me/unread-count. It reads Prisma only, so
// the module stays free of cross-module deps (no cycle with notifications).
//
// UX phase B8: the account's push switch (GET/PATCH
// /v1/me/notification-settings) lives here too: it is read where the tokens
// are read.
// =============================================================================

@Module({
  imports: [PrismaModule],
  controllers: [PushController, NotificationSettingsController],
  providers: [
    PushService,
    DeviceTokenRepository,
    BadgeRepository,
    NotificationSettingsRepository,
  ],
  exports: [PushService, DeviceTokenRepository, BadgeRepository],
})
export class PushModule {}
