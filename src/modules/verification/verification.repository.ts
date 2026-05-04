import { Injectable } from '@nestjs/common';
import type { Prisma, Verification } from '@prisma/client';

import { PrismaService } from '../../infra/prisma/prisma.service';

@Injectable()
export class VerificationRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(data: Prisma.VerificationCreateInput): Promise<Verification> {
    return this.prisma.verification.create({ data });
  }

  findById(id: string): Promise<Verification | null> {
    return this.prisma.verification.findUnique({ where: { id } });
  }

  /** Latest-first list of all verifications for a single user. */
  listForUser(userId: string): Promise<Verification[]> {
    return this.prisma.verification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Has the user already filed a verification that's still being reviewed? */
  findPendingForUser(userId: string): Promise<Verification | null> {
    return this.prisma.verification.findFirst({
      where: { userId, status: 'PENDING' },
    });
  }

  /** Admin queue. Filter by status, latest-first. */
  list(filter: { status?: Prisma.VerificationWhereInput['status'] }): Promise<Verification[]> {
    return this.prisma.verification.findMany({
      where: filter.status ? { status: filter.status } : undefined,
      orderBy: { createdAt: 'desc' },
    });
  }

  update(id: string, data: Prisma.VerificationUpdateInput): Promise<Verification> {
    return this.prisma.verification.update({ where: { id }, data });
  }
}
