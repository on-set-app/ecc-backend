import { Injectable } from '@nestjs/common';
import type { MediaAsset, Prisma } from '@prisma/client';

import { PrismaService } from '../../infra/prisma/prisma.service';

@Injectable()
export class MediaRepository {
  constructor(private readonly prisma: PrismaService) {}

  listActiveByTalent(talentId: string): Promise<MediaAsset[]> {
    return this.prisma.mediaAsset.findMany({
      where: { talentId, deletedAt: null },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
    });
  }

  countActiveByTalent(talentId: string): Promise<number> {
    return this.prisma.mediaAsset.count({
      where: { talentId, deletedAt: null },
    });
  }

  findById(id: string): Promise<MediaAsset | null> {
    return this.prisma.mediaAsset.findUnique({ where: { id } });
  }

  async createAndEnforcePrimary(
    talentId: string,
    data: Omit<Prisma.MediaAssetUncheckedCreateInput, 'talentId'>,
  ): Promise<MediaAsset> {
    return this.prisma.$transaction(async (tx) => {
      if (data.isPrimary) {
        await tx.mediaAsset.updateMany({
          where: { talentId, isPrimary: true, deletedAt: null },
          data: { isPrimary: false },
        });
      }
      // One AUDIO sample per dialect — uploading a new sample for an
      // existing dialect supersedes the old one (soft-delete it). This
      // keeps the talent's voice library tidy and avoids duplicates
      // showing up on the public profile.
      if (data.kind === 'AUDIO' && data.dialect) {
        await tx.mediaAsset.updateMany({
          where: {
            talentId,
            kind: 'AUDIO',
            dialect: data.dialect,
            deletedAt: null,
          },
          data: { deletedAt: new Date() },
        });
      }
      return tx.mediaAsset.create({ data: { ...data, talentId } });
    });
  }

  softDelete(id: string): Promise<MediaAsset> {
    return this.prisma.mediaAsset.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }
}
