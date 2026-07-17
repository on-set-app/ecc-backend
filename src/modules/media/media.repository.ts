import { Injectable } from '@nestjs/common';
import type { MediaAsset, Prisma } from '@prisma/client';

import { PrismaService } from '../../infra/prisma/prisma.service';

// The public gallery is IMAGE + VIDEO; AUDIO (voice samples) is keyed by
// dialect and never competes for gallery slots or ordering.
const GALLERY_KINDS = ['IMAGE', 'VIDEO'] as const;

@Injectable()
export class MediaRepository {
  constructor(private readonly prisma: PrismaService) {}

  listActiveByTalent(talentId: string): Promise<MediaAsset[]> {
    return this.prisma.mediaAsset.findMany({
      where: { talentId, deletedAt: null },
      // Talent-controlled order; createdAt tie-break keeps legacy rows
      // (all position 0 before the backfill migration) stable.
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
  }

  listActiveGalleryByTalent(talentId: string): Promise<MediaAsset[]> {
    return this.prisma.mediaAsset.findMany({
      where: { talentId, deletedAt: null, kind: { in: [...GALLERY_KINDS] } },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /** Gallery cap counts IMAGE + VIDEO only. */
  countActiveGalleryByTalent(talentId: string): Promise<number> {
    return this.prisma.mediaAsset.count({
      where: { talentId, deletedAt: null, kind: { in: [...GALLERY_KINDS] } },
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
      // New gallery assets append at the end of the talent's order.
      // AUDIO keeps position 0 — it's never rendered by position.
      let position = 0;
      if (data.kind !== 'AUDIO') {
        const max = await tx.mediaAsset.aggregate({
          where: { talentId, deletedAt: null, kind: { in: [...GALLERY_KINDS] } },
          _max: { position: true },
        });
        position = (max._max.position ?? -1) + 1;
      }
      return tx.mediaAsset.create({ data: { ...data, talentId, position } });
    });
  }

  /**
   * Full-order rewrite: index in `ids` becomes the asset's position.
   * Caller (service) has already validated that `ids` is exactly the
   * talent's active gallery id set; talentId in the WHERE is defense in
   * depth against races with concurrent deletes.
   */
  async reorder(talentId: string, ids: readonly string[]): Promise<void> {
    await this.prisma.$transaction(
      ids.map((id, index) =>
        this.prisma.mediaAsset.updateMany({
          where: { id, talentId, deletedAt: null },
          data: { position: index },
        }),
      ),
    );
  }

  /** Demote any current primary and promote `id`, atomically. */
  async setPrimary(talentId: string, id: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.mediaAsset.updateMany({
        where: { talentId, isPrimary: true, deletedAt: null, NOT: { id } },
        data: { isPrimary: false },
      }),
      this.prisma.mediaAsset.updateMany({
        where: { id, talentId, deletedAt: null },
        data: { isPrimary: true },
      }),
    ]);
  }

  softDelete(id: string): Promise<MediaAsset> {
    return this.prisma.mediaAsset.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }
}
