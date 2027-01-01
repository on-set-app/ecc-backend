import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { MessagingModule } from "../messaging/messaging.module";
import { ProjectModule } from "../project/project.module";
import { ProjectAccessModule } from "../project-team/project-access.module";

import { TabBadgesController } from "./tab-badges.controller";
import { TabBadgesRepository } from "./tab-badges.repository";
import { TabBadgesService } from "./tab-badges.service";

// =============================================================================
// TabBadgesModule — Update 5 tab numbers. A leaf: it reads through
// MessagingService (the Messages number, the inbox's own rule and cache),
// ProjectService (the project cards' "seen" for one role) and
// ProjectAccessService (the team member's projects); nothing depends on it.
// =============================================================================

@Module({
  imports: [PrismaModule, MessagingModule, ProjectModule, ProjectAccessModule],
  controllers: [TabBadgesController],
  providers: [TabBadgesService, TabBadgesRepository],
})
export class TabBadgesModule {}
