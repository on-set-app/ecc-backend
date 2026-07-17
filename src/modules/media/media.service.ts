import { Injectable } from '@nestjs/common';
import { ulid } from 'ulid';

import {
  MEDIA_ALLOWED_AUDIO_TYPES,
  MEDIA_ALLOWED_IMAGE_TYPES,
  MEDIA_ALLOWED_VIDEO_TYPES,
  MEDIA_MAX_GALLERY_ASSETS_PER_TALENT,
  MEDIA_MAX_AUDIO_BYTES,
  MEDIA_MAX_IMAGE_BYTES,
  MEDIA_MAX_VIDEO_BYTES,
  type CreateUploadUrlInput,
  type CreateUploadUrlResponse,
  type MediaAssetView,
  type MediaKind,
  type RegisterMediaInput,
} from '@shared';

import { NotFoundError } from '../../common/errors/app-error';
import {
  MediaContentTypeUnsupportedError,
  MediaLimitReachedError,
  MediaNotOwnedError,
  MediaTooLargeError,
  MediaUploadMismatchError,
} from '../../common/errors/domain-errors';
import { R2Service } from '../../infra/media/r2.service';
import { TalentRepository } from '../talent/talent.repository';
import { TalentService } from '../talent/talent.service';

import { toMediaAssetView } from './media.mapper';
import { MediaRepository } from './media.repository';

const ALLOWED_TYPES: Record<MediaKind, readonly string[]> = {
  IMAGE: MEDIA_ALLOWED_IMAGE_TYPES,
  VIDEO: MEDIA_ALLOWED_VIDEO_TYPES,
  AUDIO: MEDIA_ALLOWED_AUDIO_TYPES,
};

const MAX_BYTES: Record<MediaKind, number> = {
  IMAGE: MEDIA_MAX_IMAGE_BYTES,
  VIDEO: MEDIA_MAX_VIDEO_BYTES,
  AUDIO: MEDIA_MAX_AUDIO_BYTES,
};

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
};

@Injectable()
export class MediaService {
  constructor(
    private readonly repo: MediaRepository,
    private readonly talent: TalentRepository,
    private readonly r2: R2Service,
    private readonly talentService: TalentService,
  ) {}

  async createUploadUrl(
    userId: string,
    input: CreateUploadUrlInput,
  ): Promise<CreateUploadUrlResponse> {
    const talent = await this.loadTalentId(userId);
    this.assertContentType(input.kind, input.contentType);
    this.assertSize(input.kind, input.sizeBytes);

    const count = await this.repo.countActiveByTalent(talent);
    if (count >= MEDIA_MAX_GALLERY_ASSETS_PER_TALENT) {
      throw new MediaLimitReachedError(
        'Media limit reached',
        `Maximum ${MEDIA_MAX_GALLERY_ASSETS_PER_TALENT} assets per talent.`,
      );
    }

    const ext = EXTENSIONS[input.contentType] ?? 'bin';
    const key = `talent/${talent}/${input.kind.toLowerCase()}/${ulid()}.${ext}`;

    const presigned = await this.r2.createPresignedPut({
      key,
      contentType: input.contentType,
      contentLength: input.sizeBytes,
    });

    return {
      key: presigned.key,
      uploadUrl: presigned.uploadUrl,
      publicUrl: presigned.publicUrl,
      expiresAt: presigned.expiresAt.toISOString(),
      headers: presigned.headers,
    };
  }

  async register(userId: string, input: RegisterMediaInput): Promise<MediaAssetView> {
    const talent = await this.loadTalentId(userId);

    if (!input.key.startsWith(`talent/${talent}/`)) {
      throw new MediaUploadMismatchError(
        'Upload key mismatch',
        'Registered key does not belong to this talent.',
      );
    }

    if (input.mimeType) {
      this.assertContentType(input.kind, input.mimeType);
    }
    if (input.sizeBytes) {
      this.assertSize(input.kind, input.sizeBytes);
    }

    const count = await this.repo.countActiveByTalent(talent);
    if (count >= MEDIA_MAX_GALLERY_ASSETS_PER_TALENT) {
      throw new MediaLimitReachedError('Media limit reached');
    }

    const url = this.r2.publicUrlFor(input.key);

    const asset = await this.repo.createAndEnforcePrimary(talent, {
      kind: input.kind,
      url,
      isPrimary: input.isPrimary,
      durationMs: input.durationMs,
      sizeBytes: input.sizeBytes,
      mimeType: input.mimeType,
      dialect: input.dialect ?? null,
    });

    // Profile completeness depends on mediaCount + primaryPhotoPresent.
    // Recompute now so /talents/me reflects the new state immediately —
    // otherwise the home's progress ring stays stale until the next
    // unrelated PATCH from the client.
    await this.talentService.recomputeCompletenessForTalent(talent);

    return toMediaAssetView(asset);
  }

  async remove(userId: string, id: string): Promise<void> {
    const talentId = await this.loadTalentId(userId);
    const asset = await this.repo.findById(id);
    if (!asset || asset.deletedAt) throw new NotFoundError('Media asset not found');
    if (asset.talentId !== talentId) {
      throw new MediaNotOwnedError('You do not own this media asset');
    }
    await this.repo.softDelete(id);
    await this.r2.deleteObject(this.keyFromUrl(asset.url)).catch(() => {
      // Best-effort; soft-delete in DB is authoritative. Orphaned R2 objects
      // are swept by a scheduled reaper (see next-steps.md Phase 5).
    });
    // Same rationale as register() — completeness must reflect the loss.
    await this.talentService.recomputeCompletenessForTalent(talentId);
  }

  async list(userId: string): Promise<MediaAssetView[]> {
    const talent = await this.loadTalentId(userId);
    const assets = await this.repo.listActiveByTalent(talent);
    return assets.map(toMediaAssetView);
  }

  private async loadTalentId(userId: string): Promise<string> {
    const profile = await this.talent.findByUserId(userId);
    if (!profile) throw new NotFoundError('Talent profile not found');
    return profile.id;
  }

  private assertContentType(kind: MediaKind, contentType: string): void {
    if (!ALLOWED_TYPES[kind].includes(contentType)) {
      throw new MediaContentTypeUnsupportedError(
        'Unsupported content type',
        `'${contentType}' is not allowed for ${kind}.`,
      );
    }
  }

  private assertSize(kind: MediaKind, sizeBytes: number): void {
    const max = MAX_BYTES[kind];
    if (sizeBytes > max) {
      throw new MediaTooLargeError(
        'Media too large',
        `${kind} size ${sizeBytes} exceeds limit ${max}.`,
      );
    }
  }

  private keyFromUrl(url: string): string {
    const base = this.r2.publicUrlFor('');
    return url.startsWith(base) ? url.slice(base.length) : url;
  }
}
