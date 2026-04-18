import { Module } from '@nestjs/common';

import { PrismaModule } from '../../infra/prisma/prisma.module';

import { ProducerController } from './producer.controller';
import { ProducerRepository } from './producer.repository';
import { ProducerService } from './producer.service';

@Module({
  imports: [PrismaModule],
  controllers: [ProducerController],
  providers: [ProducerService, ProducerRepository],
  exports: [ProducerService, ProducerRepository],
})
export class ProducerModule {}
