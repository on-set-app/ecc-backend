import { Module } from "@nestjs/common";

import { ApplicationModule } from "../application/application.module";
import { ProducerModule } from "../producer/producer.module";
import { ProjectAccessModule } from "../project-team/project-access.module";
import { TalentModule } from "../talent/talent.module";

import { InvitationController } from "./invitation.controller";
import { InvitationListener } from "./invitation.listener";
import { InvitationRepository } from "./invitation.repository";
import { InvitationService } from "./invitation.service";

@Module({
  imports: [
    ApplicationModule,
    ProducerModule,
    TalentModule,
    // UX phase B6: the team permission check.
    ProjectAccessModule,
  ],
  controllers: [InvitationController],
  providers: [InvitationService, InvitationRepository, InvitationListener],
  exports: [InvitationService],
})
export class InvitationModule {}
