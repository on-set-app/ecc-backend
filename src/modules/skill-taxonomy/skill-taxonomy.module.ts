import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import { SkillTaxonomyController } from "./skill-taxonomy.controller";
import { SkillTaxonomyRepository } from "./skill-taxonomy.repository";
import { SkillTaxonomyService } from "./skill-taxonomy.service";

/**
 * The live skills taxonomy: public read + the cached service that profile
 * validation reads. Admin CRUD lives in AdminModule (admin/skill-taxonomy).
 */
@Module({
  imports: [PrismaModule],
  controllers: [SkillTaxonomyController],
  providers: [SkillTaxonomyRepository, SkillTaxonomyService],
  exports: [SkillTaxonomyRepository, SkillTaxonomyService],
})
export class SkillTaxonomyModule {}
