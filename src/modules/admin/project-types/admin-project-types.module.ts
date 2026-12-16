import { Module } from "@nestjs/common";

import { PrismaModule } from "../../../infra/prisma/prisma.module";
import { ProjectTypeTaxonomyModule } from "../../project-type-taxonomy/project-type-taxonomy.module";

import { AdminProjectTypesController } from "./admin-project-types.controller";
import { ProjectTypeAdminService } from "./project-type-admin.service";
import { ProjectTypeGroupAdminService } from "./project-type-group-admin.service";
import { ProjectTypeWriteRepository } from "./project-type-write.repository";

/**
 * /v1/admin/project-types/** (round 4 set 3). Its own module so the admin
 * module only imports it; the global guards (JWT, roles, role scope) apply
 * as everywhere. AuditService comes from the global AuditModule.
 */
@Module({
  imports: [PrismaModule, ProjectTypeTaxonomyModule],
  controllers: [AdminProjectTypesController],
  providers: [
    ProjectTypeWriteRepository,
    ProjectTypeGroupAdminService,
    ProjectTypeAdminService,
  ],
})
export class AdminProjectTypesModule {}
