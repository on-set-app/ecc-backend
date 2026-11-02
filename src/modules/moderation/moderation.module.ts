import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { NotificationModule } from "../notification/notification.module";
import { PushModule } from "../push/push.module";

import { ContentVisibilityService } from "./content-visibility.service";
import { ModerationAdminController } from "./moderation-admin.controller";
import { ModerationNotifier } from "./moderation-notifier.service";

/**
 * QA 2026-11-02: moderation outcomes + the reversible takedown, shared by
 * the project, report and admin-user moderation paths.
 */
@Module({
  imports: [PrismaModule, NotificationModule, PushModule],
  controllers: [ModerationAdminController],
  providers: [ModerationNotifier, ContentVisibilityService],
  exports: [ModerationNotifier, ContentVisibilityService],
})
export class ModerationModule {}
