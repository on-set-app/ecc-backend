import { z } from 'zod';
import { DialectValues, MediaKindValues } from '../enums';

export const MEDIA_MAX_ASSETS_PER_TALENT = 10;
export const MEDIA_MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MEDIA_MAX_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB
export const MEDIA_MAX_AUDIO_BYTES = 20 * 1024 * 1024; // 20 MB
export const MEDIA_MAX_VIDEO_DURATION_MS = 60_000;

export const MEDIA_ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MEDIA_ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/quicktime'] as const;
export const MEDIA_ALLOWED_AUDIO_TYPES = ['audio/mpeg', 'audio/mp4', 'audio/aac'] as const;

export const CreateUploadUrlInput = z.object({
  kind: z.enum(MediaKindValues),
  contentType: z.string().trim().min(1).max(120),
  sizeBytes: z.number().int().positive().max(MEDIA_MAX_VIDEO_BYTES),
});
export type CreateUploadUrlInput = z.infer<typeof CreateUploadUrlInput>;

export const CreateUploadUrlResponse = z.object({
  key: z.string(),
  uploadUrl: z.string().url(),
  publicUrl: z.string().url(),
  expiresAt: z.string().datetime(),
  headers: z.record(z.string()),
});
export type CreateUploadUrlResponse = z.infer<typeof CreateUploadUrlResponse>;

export const RegisterMediaInput = z
  .object({
    key: z.string().trim().min(1),
    kind: z.enum(MediaKindValues),
    isPrimary: z.boolean().default(false),
    durationMs: z.number().int().positive().max(MEDIA_MAX_VIDEO_DURATION_MS).optional(),
    sizeBytes: z.number().int().positive().optional(),
    mimeType: z.string().trim().min(1).max(120).optional(),
    // For AUDIO assets only: which dialect this voice sample demonstrates.
    // Required when kind === 'AUDIO'; rejected for IMAGE/VIDEO so the
    // dialect field stays meaningful.
    dialect: z.enum(DialectValues).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.kind === 'AUDIO' && !data.dialect) {
      ctx.addIssue({
        code: 'custom',
        path: ['dialect'],
        message: 'dialect is required for AUDIO assets',
      });
    }
    if (data.kind !== 'AUDIO' && data.dialect) {
      ctx.addIssue({
        code: 'custom',
        path: ['dialect'],
        message: 'dialect only applies to AUDIO assets',
      });
    }
  });
export type RegisterMediaInput = z.infer<typeof RegisterMediaInput>;

export const MediaAssetView = z.object({
  id: z.string(),
  kind: z.enum(MediaKindValues),
  url: z.string().url(),
  thumbUrl: z.string().url().nullable(),
  durationMs: z.number().int().nullable(),
  sizeBytes: z.number().int().nullable(),
  mimeType: z.string().nullable(),
  isPrimary: z.boolean(),
  dialect: z.enum(DialectValues).nullable(),
  createdAt: z.string().datetime(),
});
export type MediaAssetView = z.infer<typeof MediaAssetView>;
