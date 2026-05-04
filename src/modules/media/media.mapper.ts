import type { MediaAsset } from '@prisma/client';

import type { Dialect, MediaAssetView, MediaKind } from '@shared';

export function toMediaAssetView(asset: MediaAsset): MediaAssetView {
  return {
    id: asset.id,
    kind: asset.kind as MediaKind,
    url: asset.url,
    thumbUrl: asset.thumbUrl ?? null,
    durationMs: asset.durationMs ?? null,
    sizeBytes: asset.sizeBytes ?? null,
    mimeType: asset.mimeType ?? null,
    isPrimary: asset.isPrimary,
    dialect: (asset.dialect as Dialect | null) ?? null,
    createdAt: asset.createdAt.toISOString(),
  };
}
