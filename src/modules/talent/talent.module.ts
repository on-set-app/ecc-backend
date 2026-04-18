import { Module } from '@nestjs/common';

import { PrismaModule } from '../../infra/prisma/prisma.module';

import { TalentController } from './talent.controller';
import { TalentRepository } from './talent.repository';
import { TalentService } from './talent.service';

@Module({
  imports: [PrismaModule],
  controllers: [TalentController],
  providers: [TalentService, TalentRepository],
  exports: [TalentService, TalentRepository],
})
export class TalentModule {}
