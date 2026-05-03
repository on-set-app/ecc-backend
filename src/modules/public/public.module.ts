import { Module } from '@nestjs/common';

import { ProducerModule } from '../producer/producer.module';
import { TalentModule } from '../talent/talent.module';

import { PublicController } from './public.controller';

@Module({
  imports: [TalentModule, ProducerModule],
  controllers: [PublicController],
})
export class PublicModule {}
