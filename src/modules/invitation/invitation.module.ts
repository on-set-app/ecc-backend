import { Module } from "@nestjs/common";

import { ApplicationModule } from "../application/application.module";
import { AvailabilityModule } from "../availability/availability.module";
import { ProducerModule } from "../producer/producer.module";
import { TalentModule } from "../talent/talent.module";

import { InvitationController } from "./invitation.controller";
import { InvitationListener } from "./invitation.listener";
import { InvitationRepository } from "./invitation.repository";
import { InvitationService } from "./invitation.service";

@Module({
  imports: [
    ApplicationModule,
    AvailabilityModule,
    ProducerModule,
    TalentModule,
  ],
  controllers: [InvitationController],
  providers: [InvitationService, InvitationRepository, InvitationListener],
  exports: [InvitationService],
})
export class InvitationModule {}
