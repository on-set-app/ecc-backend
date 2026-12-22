import { Module } from "@nestjs/common";

import { R2Module } from "../../infra/media/r2.module";
import { PrismaModule } from "../../infra/prisma/prisma.module";
import { ModerationModule } from "../moderation/moderation.module";
import { ProducerModule } from "../producer/producer.module";
import { ProjectAccessModule } from "../project-team/project-access.module";
import { ProjectTypeTaxonomyModule } from "../project-type-taxonomy/project-type-taxonomy.module";
import { VerificationModule } from "../verification/verification.module";

import { ProjectAdminController } from "./project-admin.controller";
import { ProjectDeadlineCron } from "./project-deadline.cron";
import { ProjectModerationService } from "./project-moderation.service";
import { ProjectReviewService } from "./project-review.service";
import { ProjectController } from "./project.controller";
import { ProjectRepository } from "./project.repository";
import { ProjectService } from "./project.service";
import { RoleController } from "./role.controller";
import { RoleRepository } from "./role.repository";

// ProducerModule is imported so we can resolve ProducerRepository in
// ProjectService (the cross-module ownership check). Sprint 3 will
// additionally use the producer profile's verified flag for the submit
// gate via the same import. Round 4 set 2 moved that gate to the admin's
// first approval, which reads the business verification from
// VerificationModule (ProducerVerificationService).
//
// RoleController + RoleRepository (Sprint 2) live in this module because
// roles are part of the Project aggregate — keeping them co-located avoids
// a circular dependency between hypothetical ProjectModule + RoleModule.
@Module({
  imports: [
    PrismaModule,
    ProducerModule,
    R2Module,
    ModerationModule,
    VerificationModule,
    ProjectTypeTaxonomyModule,
    // UX phase B6: the team permission check on every project action.
    ProjectAccessModule,
  ],
  controllers: [ProjectController, ProjectAdminController, RoleController],
  providers: [
    ProjectService,
    ProjectReviewService,
    // QA 2026-11-02: admin approve/reject (moderation slice).
    ProjectModerationService,
    ProjectRepository,
    RoleRepository,
    // ON-SET Phase 7: hourly apply-deadline sweep. Its @Cron fires only in
    // CRON_MODE=in-process; in production Cloud Scheduler calls CronModule.
    ProjectDeadlineCron,
  ],
  exports: [ProjectService, ProjectDeadlineCron],
})
export class ProjectModule {}
