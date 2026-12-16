import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { ProducerModule } from "../producer/producer.module";
import { ReferralModule } from "../referral/referral.module";
import { SkillTaxonomyModule } from "../skill-taxonomy/skill-taxonomy.module";

import { TalentSearchController } from "./talent-search.controller";
import { TalentController } from "./talent.controller";
import { TalentRepository } from "./talent.repository";
import { TalentService } from "./talent.service";

// ProducerModule is imported so TalentService can resolve ProducerRepository
// for the canSearchTalent gate on talent search (Sprint 3). The same import
// pattern is used in ProjectModule for the cross-module ownership check.
@Module({
  imports: [PrismaModule, ProducerModule, SkillTaxonomyModule, ReferralModule],
  controllers: [TalentController, TalentSearchController],
  providers: [TalentService, TalentRepository],
  exports: [TalentService, TalentRepository],
})
export class TalentModule {}
