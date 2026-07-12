import { Module } from '@nestjs/common';

import { PrismaModule } from '../../infra/prisma/prisma.module';
import { ProducerModule } from '../producer/producer.module';
import { TalentModule } from '../talent/talent.module';

import { MessagingController } from './messaging.controller';
import { MessagingListener } from './messaging.listener';
import { MessagingRepository } from './messaging.repository';
import { MessagingService } from './messaging.service';

// =============================================================================
// MessagingModule — Sprint 6 wiring.
// -----------------------------------------------------------------------------
// Cross-module deps:
//   - TalentModule    → TalentRepository for findByUserId (resolveSide)
//   - ProducerModule  → ProducerRepository for findByUserId (resolveSide)
//   - PrismaModule    → direct user.locale + thread.findUnique reads
//                       in the listener (no separate users repo)
//
// The listener subscribes to application + booking events via the
// global EventEmitter2 registered in AppModule. No explicit
// dependency on ApplicationModule or BookingModule — events flow
// through the bus, not through imports.
//
// MessagingService is exported so future modules (push delivery in
// Sprint 7) can call `unreadCount` without re-wiring auth.
// =============================================================================

@Module({
  imports: [PrismaModule, TalentModule, ProducerModule],
  controllers: [MessagingController],
  providers: [MessagingService, MessagingRepository, MessagingListener],
  exports: [MessagingService],
})
export class MessagingModule {}
