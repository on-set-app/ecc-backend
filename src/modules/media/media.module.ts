import { Module } from '@nestjs/common';

import { R2Module } from '../../infra/media/r2.module';
import { PrismaModule } from '../../infra/prisma/prisma.module';
import { TalentModule } from '../talent/talent.module';

import { MediaController } from './media.controller';
import { MediaRepository } from './media.repository';
import { MediaService } from './media.service';

@Module({
  imports: [PrismaModule, R2Module, TalentModule],
  controllers: [MediaController],
  providers: [MediaService, MediaRepository],
  exports: [MediaService, MediaRepository],
})
export class MediaModule {}
