import { Module } from '@nestjs/common';

import { PrismaModule } from '../../infra/prisma/prisma.module';
import { TalentModule } from '../talent/talent.module';

import { AvailabilityController } from './availability.controller';
import { AvailabilityRepository } from './availability.repository';
import { AvailabilityService } from './availability.service';
import { ConflictService } from './conflict.service';

// =============================================================================
// AvailabilityModule — ON-SET Phase 8.
// -----------------------------------------------------------------------------
// Owns the talent's calendar and the conflict checker built on it.
//
// ConflictService is exported because four other modules ask the same
// question (discovery, booking, invitation, hub). Keeping one implementation
// is not tidiness: the answer the auto-decline acts on has to be the same one
// the user was shown, and two copies would diverge the first time either
// changed.
// =============================================================================
@Module({
  imports: [PrismaModule, TalentModule],
  controllers: [AvailabilityController],
  providers: [AvailabilityService, AvailabilityRepository, ConflictService],
  exports: [ConflictService, AvailabilityRepository],
})
export class AvailabilityModule {}
