import { Module } from '@nestjs/common';

import { PrismaModule } from '../../infra/prisma/prisma.module';
import { ProducerModule } from '../producer/producer.module';

import { ProjectController } from './project.controller';
import { ProjectRepository } from './project.repository';
import { ProjectService } from './project.service';

// ProducerModule is imported so we can resolve ProducerRepository in
// ProjectService (the cross-module ownership check). Sprint 3 will
// additionally use the producer profile's verified flag for the submit
// gate via the same import.
@Module({
  imports: [PrismaModule, ProducerModule],
  controllers: [ProjectController],
  providers: [ProjectService, ProjectRepository],
  exports: [ProjectService],
})
export class ProjectModule {}
