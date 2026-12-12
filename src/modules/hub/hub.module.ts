import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { TalentModule } from "../talent/talent.module";

import { HubController } from "./hub.controller";
import { HubRepository } from "./hub.repository";
import { HubService } from "./hub.service";

// =============================================================================
// HubModule — the talent home screen aggregate (ON-SET Phase 8).
// =============================================================================
@Module({
  imports: [PrismaModule, TalentModule],
  controllers: [HubController],
  providers: [HubService, HubRepository],
})
export class HubModule {}
