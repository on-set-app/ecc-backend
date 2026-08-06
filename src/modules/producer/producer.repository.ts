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

  /**
   * ON-SET Phase 6 — the two facts the producer trust card needs that don't
   * live on the profile row: what the platform checked, and how much work
   * this producer has actually published.
   *
   * The verification lookup takes the most recent APPROVED row for the
   * owning user. A producer may hold several over time (a licence renewal,
   * a second registry); the newest approval is the one worth publishing.
   */
  async findTrustFacts(profile: ProducerProfile): Promise<{
    referenceNumber: string | null;
    verifiedAt: Date | null;
    projectsCount: number;
  }> {
    const [verification, projectsCount] = await Promise.all([
      this.prisma.verification.findFirst({
        where: { userId: profile.userId, status: 'APPROVED' },
        orderBy: { reviewedAt: 'desc' },
        select: { referenceNumber: true, reviewedAt: true },
      }),
      // PUBLISHED only. Drafts and rejected submissions are not evidence of
      // anything a talent should weigh, and counting them would let a
      // producer inflate the number by creating drafts nobody can see.
      this.prisma.project.count({
        where: { producerId: profile.id, status: 'PUBLISHED' },
      }),
    ]);

    return {
      referenceNumber: verification?.referenceNumber ?? null,
      verifiedAt: verification?.reviewedAt ?? null,
      projectsCount,
    };
  }
}
