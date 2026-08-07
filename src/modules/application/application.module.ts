import { Module } from '@nestjs/common';

import { PrismaModule } from '../../infra/prisma/prisma.module';
import { ProducerModule } from '../producer/producer.module';
import { TalentModule } from '../talent/talent.module';

import { ApplicationProducerController } from './application-producer.controller';
import { ApplicationController } from './application.controller';
import { ApplicationListener } from './application.listener';
import { ApplicationRepository } from './application.repository';
import { ApplicationService } from './application.service';

// =============================================================================
// ApplicationModule — Sprint 4 marketplace loop wiring.
// -----------------------------------------------------------------------------
// Cross-module deps:
//   - TalentModule    → TalentRepository for findByUserId (apply / withdraw)
//   - ProducerModule  → ProducerRepository for findByUserId (review surface)
//
// Both are exported by their respective modules. We deliberately avoid
// importing ProjectModule to keep the dependency graph linear: Application
// reads roles via PrismaService directly through ApplicationRepository
// (`findRoleForApply`), not through RoleRepository — the read is a tiny
// projection (id + closedAt + project.status), not the full role row.
// =============================================================================
@Module({
  imports: [PrismaModule, TalentModule, ProducerModule],
  controllers: [ApplicationController, ApplicationProducerController],
  providers: [ApplicationService, ApplicationRepository, ApplicationListener],
  exports: [ApplicationService, ApplicationRepository],
})
export class ApplicationModule {}
