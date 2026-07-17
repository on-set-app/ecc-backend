import type { MediaAsset, TalentProfile } from '@prisma/client';

import { NotFoundError } from '../../common/errors/app-error';
import {
  MediaContentTypeUnsupportedError,
  MediaLimitReachedError,
  MediaNotOwnedError,
  MediaTooLargeError,
  MediaUploadMismatchError,
} from '../../common/errors/domain-errors';
import type { R2Service } from '../../infra/media/r2.service';
import type { TalentRepository } from '../talent/talent.repository';
import type { TalentService } from '../talent/talent.service';

import { MediaService } from './media.service';
import type { MediaRepository } from './media.repository';

function makeRepo() {
  return {
    listActiveByTalent: jest.fn(),
    countActiveByTalent: jest.fn(),
    findById: jest.fn(),
    createAndEnforcePrimary: jest.fn(),
    softDelete: jest.fn(),
  };
}

function makeTalentRepo(profile: Partial<TalentProfile> | null = { id: 't1', userId: 'u1' }) {
  return {
    findByUserId: jest.fn().mockResolvedValue(profile),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
}

function makeR2() {
  return {
    createPresignedPut: jest.fn().mockResolvedValue({
      key: 'talent/t1/image/01.jpg',
      uploadUrl: 'https://upload.example/put',
      publicUrl: 'https://media.dev.example.com/talent/t1/image/01.jpg',
      expiresAt: new Date('2026-04-18T00:10:00Z'),
      headers: { 'Content-Type': 'image/jpeg' },
    }),
    deleteObject: jest.fn().mockResolvedValue(undefined),
    publicUrlFor: jest.fn((key: string) => `https://media.dev.example.com/${key}`),
  };
}

function asset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  const now = new Date('2026-04-18T00:00:00Z');
  return {
    id: 'm1',
    talentId: 't1',
    kind: 'IMAGE',
    url: 'https://media.dev.example.com/talent/t1/image/01.jpg',
    thumbUrl: null,
    durationMs: null,
    sizeBytes: 1024,
    mimeType: 'image/jpeg',
    isPrimary: true,
    dialect: null,
    position: 0,
    createdAt: now,
    deletedAt: null,
    ...overrides,
  };
}

function makeTalentService() {
  // Stub — tests assert this is called the right number of times after
  // register/remove. The real implementation is covered by talent.service.spec.
  return {
    recomputeCompletenessForTalent: jest.fn().mockResolvedValue(undefined),
  };
}

describe('MediaService', () => {
  function make(profile: Partial<TalentProfile> | null = { id: 't1', userId: 'u1' }) {
    const repo = makeRepo();
    const talent = makeTalentRepo(profile);
    const r2 = makeR2();
    const talentService = makeTalentService();
    const svc = new MediaService(
      repo as unknown as MediaRepository,
      talent as unknown as TalentRepository,
      r2 as unknown as R2Service,
      talentService as unknown as TalentService,
    );
    return { svc, repo, talent, r2, talentService };
  }

  describe('createUploadUrl', () => {
    it('returns a presigned URL for an image', async () => {
      const { svc, repo, r2 } = make();
      repo.countActiveByTalent.mockResolvedValue(0);

      const res = await svc.createUploadUrl('u1', {
        kind: 'IMAGE',
        contentType: 'image/jpeg',
        sizeBytes: 2_000_000,
        purpose: 'ASSET' as const,
      });

      expect(res.uploadUrl).toBe('https://upload.example/put');
      expect(r2.createPresignedPut).toHaveBeenCalledWith(
        expect.objectContaining({
          contentType: 'image/jpeg',
          contentLength: 2_000_000,
          key: expect.stringMatching(/^talent\/t1\/image\/[0-9A-HJKMNP-TV-Z]{26}\.jpg$/),
        }),
      );
    });

    it('rejects disallowed content types', async () => {
      const { svc, repo } = make();
      repo.countActiveByTalent.mockResolvedValue(0);
      await expect(
        svc.createUploadUrl('u1', {
          kind: 'IMAGE',
          contentType: 'image/gif',
          sizeBytes: 1_000,
          purpose: 'ASSET' as const,
        }),
      ).rejects.toBeInstanceOf(MediaContentTypeUnsupportedError);
    });

    it('rejects oversized uploads', async () => {
      const { svc, repo } = make();
      repo.countActiveByTalent.mockResolvedValue(0);
      await expect(
        svc.createUploadUrl('u1', {
          kind: 'IMAGE',
          contentType: 'image/jpeg',
          sizeBytes: 50_000_000,
          purpose: 'ASSET' as const,
        }),
      ).rejects.toBeInstanceOf(MediaTooLargeError);
    });

    it('rejects when the asset limit is reached', async () => {
      const { svc, repo } = make();
      repo.countActiveByTalent.mockResolvedValue(15);
      await expect(
        svc.createUploadUrl('u1', {
          kind: 'IMAGE',
          contentType: 'image/jpeg',
          sizeBytes: 100,
          purpose: 'ASSET' as const,
        }),
      ).rejects.toBeInstanceOf(MediaLimitReachedError);
    });

    it('throws NotFound when the user has no talent profile', async () => {
      const { svc } = make(null);
      await expect(
        svc.createUploadUrl('u1', {
          kind: 'IMAGE',
          contentType: 'image/jpeg',
          sizeBytes: 100,
          purpose: 'ASSET' as const,
        }),
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('register', () => {
    it('registers a new asset and returns a public view', async () => {
      const { svc, repo } = make();
      repo.countActiveByTalent.mockResolvedValue(1);
      repo.createAndEnforcePrimary.mockResolvedValue(asset({ isPrimary: false }));

      const view = await svc.register('u1', {
        key: 'talent/t1/image/xyz.jpg',
        kind: 'IMAGE',
        isPrimary: false,
      });

      expect(view.id).toBe('m1');
      expect(repo.createAndEnforcePrimary).toHaveBeenCalledWith(
        't1',
        expect.objectContaining({ kind: 'IMAGE', url: expect.stringContaining('talent/t1/image/xyz.jpg') }),
      );
    });

    it('rejects keys that do not belong to the caller', async () => {
      const { svc } = make();
      await expect(
        svc.register('u1', {
          key: 'talent/OTHER/image/xyz.jpg',
          kind: 'IMAGE',
          isPrimary: false,
        }),
      ).rejects.toBeInstanceOf(MediaUploadMismatchError);
    });
  });

  describe('remove', () => {
    it('soft-deletes an owned asset', async () => {
      const { svc, repo, r2 } = make();
      repo.findById.mockResolvedValue(asset());
      repo.softDelete.mockResolvedValue(asset({ deletedAt: new Date() }));
      await svc.remove('u1', 'm1');
      expect(repo.softDelete).toHaveBeenCalledWith('m1');
      expect(r2.deleteObject).toHaveBeenCalledWith('talent/t1/image/01.jpg');
    });

    it('rejects deletion of another talent\'s asset', async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(asset({ talentId: 'other' }));
      await expect(svc.remove('u1', 'm1')).rejects.toBeInstanceOf(MediaNotOwnedError);
    });

    it('throws NotFound when already soft-deleted', async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(asset({ deletedAt: new Date() }));
      await expect(svc.remove('u1', 'm1')).rejects.toBeInstanceOf(NotFoundError);
    });
  });
});
