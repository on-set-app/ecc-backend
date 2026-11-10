import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { DiscoveryModule } from "../discovery/discovery.module";
import { NotificationModule } from "../notification/notification.module";
import { TalentModule } from "../talent/talent.module";

import { SavedSearchAlertService } from "./saved-search-alert.service";
import { SavedSearchController } from "./saved-search.controller";
import { SavedSearchCron } from "./saved-search.cron";
import { SavedSearchRepository } from "./saved-search.repository";
import { SavedSearchService } from "./saved-search.service";

// =============================================================================
// SavedSearchModule — ON-SET 2 (T-04 Searches, T-05 Save this search).
// -----------------------------------------------------------------------------
// DiscoveryModule is imported for the one thing alerts must not restate: the
// feed's query. NotificationModule for NotificationSender, the single write
// path that renders, stores and pushes (so quiet hours and preferences
// apply). SavedSearchCron is exported for CronModule's dispatcher.
// =============================================================================
@Module({
  imports: [PrismaModule, TalentModule, DiscoveryModule, NotificationModule],
  controllers: [SavedSearchController],
  providers: [
    SavedSearchService,
    SavedSearchRepository,
    SavedSearchAlertService,
    SavedSearchCron,
  ],
  exports: [SavedSearchCron],
})
export class SavedSearchModule {}
