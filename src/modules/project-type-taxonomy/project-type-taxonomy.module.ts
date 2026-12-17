import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import { ProjectTypeTaxonomyController } from "./project-type-taxonomy.controller";
import { ProjectTypeTaxonomyRepository } from "./project-type-taxonomy.repository";
import { ProjectTypeTaxonomyService } from "./project-type-taxonomy.service";

/**
 * The live project type list: public read + the cached service that project
 * writes validate against. Admin CRUD lives in admin/project-types.
 */
@Module({
  imports: [PrismaModule],
  controllers: [ProjectTypeTaxonomyController],
  providers: [ProjectTypeTaxonomyRepository, ProjectTypeTaxonomyService],
  exports: [ProjectTypeTaxonomyRepository, ProjectTypeTaxonomyService],
})
export class ProjectTypeTaxonomyModule {}
