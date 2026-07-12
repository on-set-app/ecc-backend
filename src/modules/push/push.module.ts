import { Module } from '@nestjs/common';

import { PrismaModule } from '../../infra/prisma/prisma.module';

import { DeviceTokenRepository } from './device-token.repository';
import { PushController } from './push.controller';
import { PushService } from './push.service';

// =============================================================================
// PushModule — Sprint 7 push delivery.
// -----------------------------------------------------------------------------
// Self-contained: PrismaModule for the device-token repo, no other
// cross-module deps. Exports PushService so NotificationModule can
// inject it from the listener and fan out side-by-side with the
// in-app bell write.
// =============================================================================

@Module({
  imports: [PrismaModule],
  controllers: [PushController],
  providers: [PushService, DeviceTokenRepository],
  exports: [PushService, DeviceTokenRepository],
})
export class PushModule {}
