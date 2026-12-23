import { Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { ProducerModule } from "../producer/producer.module";
import { ProjectTypeTaxonomyModule } from "../project-type-taxonomy/project-type-taxonomy.module";
import { ReferralModule } from "../referral/referral.module";
import { SkillTaxonomyModule } from "../skill-taxonomy/skill-taxonomy.module";

import { TalentActivityInterceptor } from "./activity/talent-activity.interceptor";
import { TalentActivityService } from "./activity/talent-activity.service";
import { TalentBlockAdminController } from "./block/talent-block-admin.controller";
import { TalentBlockAdminService } from "./block/talent-block-admin.service";
import { TalentBlockRepository } from "./block/talent-block.repository";
import { TalentBlockService } from "./block/talent-block.service";
import { GuardianSetupService } from "./guardian-setup.service";
import { SavedTalentController } from "./saved/saved-talent.controller";
import { SavedTalentRepository } from "./saved/saved-talent.repository";
import { SavedTalentService } from "./saved/saved-talent.service";
import { TalentPromptsController } from "./talent-prompts.controller";
import { TalentPromptsService } from "./talent-prompts.service";
import { TalentSearchController } from "./talent-search.controller";
import { TalentController } from "./talent.controller";
import { TalentRepository } from "./talent.repository";
import { TalentService } from "./talent.service";

// ProducerModule is imported so TalentService can resolve ProducerRepository
// for the canSearchTalent gate on talent search (Sprint 3). The same import
// pattern is used in ProjectModule for the cross-module ownership check.
@Module({
  // ProjectTypeTaxonomyModule: a credit's format is a live project type key.
  imports: [
    PrismaModule,
    ProducerModule,
    SkillTaxonomyModule,
    ReferralModule,
    ProjectTypeTaxonomyModule,
  ],
  controllers: [
    // Talent search phase: first, so GET /v1/talents/count is the count and
    // not TalentController's GET /v1/talents/:id.
    TalentSearchController,
    TalentController,
    TalentPromptsController,
    TalentBlockAdminController,
    SavedTalentController,
  ],
  providers: [
    TalentService,
    TalentRepository,
    TalentPromptsService,
    TalentBlockService,
    TalentBlockRepository,
    TalentBlockAdminService,
    SavedTalentService,
    SavedTalentRepository,
    // UX phase B7
    GuardianSetupService,
    // lastActiveAt: every signed-in talent request marks them active.
    TalentActivityService,
    { provide: APP_INTERCEPTOR, useClass: TalentActivityInterceptor },
  ],
  exports: [TalentService, TalentRepository],
})
export class TalentModule {}
