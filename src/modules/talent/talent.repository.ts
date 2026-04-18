import { Injectable } from '@nestjs/common';
import type { Prisma, TalentProfile } from '@prisma/client';

import { PrismaService } from '../../infra/prisma/prisma.service';

@Injectable()
export class TalentRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByUserId(userId: string): Promise<TalentProfile | null> {
    return this.prisma.talentProfile.findUnique({
      where: { userId },
      include: { mediaAssets: true },
    });
  }

  findById(id: string): Promise<TalentProfile | null> {
    return this.prisma.talentProfile.findUnique({
      where: { id },
      include: { mediaAssets: true },
    });
  }

  create(data: Prisma.TalentProfileCreateInput): Promise<TalentProfile> {
    return this.prisma.talentProfile.create({ data });
  }

  update(id: string, data: Prisma.TalentProfileUpdateInput): Promise<TalentProfile> {
    return this.prisma.talentProfile.update({ where: { id }, data });
  }
}
