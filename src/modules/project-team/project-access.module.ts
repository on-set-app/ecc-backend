import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";

import { ProjectAccessService } from "./project-access.service";

// UX phase B6: the project permission check, on its own so every module that
// guards a project action (project, application, booking, invitation, client
// link, messaging) can import it without pulling in the team's invite flow.
@Module({
  imports: [PrismaModule],
  providers: [ProjectAccessService],
  exports: [ProjectAccessService],
})
export class ProjectAccessModule {}
