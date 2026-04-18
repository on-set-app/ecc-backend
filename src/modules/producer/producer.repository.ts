import { Injectable } from '@nestjs/common';
import type { Prisma, ProducerProfile } from '@prisma/client';

import { PrismaService } from '../../infra/prisma/prisma.service';

@Injectable()
export class ProducerRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByUserId(userId: string): Promise<ProducerProfile | null> {
    return this.prisma.producerProfile.findUnique({ where: { userId } });
  }

  findById(id: string): Promise<ProducerProfile | null> {
    return this.prisma.producerProfile.findUnique({ where: { id } });
  }

  create(data: Prisma.ProducerProfileCreateInput): Promise<ProducerProfile> {
    return this.prisma.producerProfile.create({ data });
  }

  update(id: string, data: Prisma.ProducerProfileUpdateInput): Promise<ProducerProfile> {
    return this.prisma.producerProfile.update({ where: { id }, data });
  }
}
