import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { AuthModule } from "../auth/auth.module";
import { NotificationModule } from "../notification/notification.module";
import { ProjectModule } from "../project/project.module";

import { ProjectAccessModule } from "./project-access.module";
import { ProjectInvitesController } from "./project-invites.controller";
import { ProjectTeamController } from "./project-team.controller";
import { ProjectTeamRepository } from "./project-team.repository";
import { ProjectTeamService } from "./project-team.service";

// UX phase B6: a project's team (members and invites). AuthModule provides
// the email port for the invite email, NotificationModule the bell rows, and
// ProjectModule the project read an accepted invite answers with.
@Module({
  imports: [
    PrismaModule,
    AuthModule,
    NotificationModule,
    ProjectModule,
    ProjectAccessModule,
  ],
  controllers: [ProjectTeamController, ProjectInvitesController],
  providers: [ProjectTeamRepository, ProjectTeamService],
})
export class ProjectTeamModule {}
