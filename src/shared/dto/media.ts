import { z } from "zod";
import { DialectValues, MediaKindValues, ShotTypeValues } from "../enums";

// Gallery cap counts IMAGE + VIDEO only. AUDIO (voice samples) is bounded
// naturally by the one-sample-per-dialect supersede rule and never competes
// for gallery slots.
export const MEDIA_MAX_GALLERY_ASSETS_PER_TALENT = 15;
export const MEDIA_MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MEDIA_MAX_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB
export const MEDIA_MAX_AUDIO_BYTES = 20 * 1024 * 1024; // 20 MB
export const MEDIA_MAX_VIDEO_DURATION_MS = 60_000;

export const MEDIA_ALLOWED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export const MEDIA_ALLOWED_VIDEO_TYPES = [
  "video/mp4",
  "video/quicktime",
] as const;
export const MEDIA_ALLOWED_AUDIO_TYPES = [
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
] as const;

// Video poster thumbnails: client-generated JPEG uploaded alongside the
// video. Never becomes a MediaAsset row (doesn't count toward the gallery
// cap); its key lives under the `thumb/` segment and is referenced via
// RegisterMediaInput.thumbKey.
export const MEDIA_THUMB_KEY_SEGMENT = "thumb";
export const MEDIA_MAX_THUMB_BYTES = 1 * 1024 * 1024; // 1 MB

// TAPE (Sprint 11): self-tape audition video requested by a producer.
// Uploaded under talent/{talentId}/tape/ and referenced from a
// TapeRequest row — never becomes a MediaAsset, never counts toward the
// gallery cap (same carve-out as THUMBNAIL).
// Typed comp-card slots are one-per-slot: registering a new IMAGE with one
// of these shotTypes supersedes (soft-deletes) the previous active asset of
// the same slot, so a replacement is net-zero against the gallery cap.
// OTHER (portfolio) stays unlimited within the cap.
export const TYPED_SHOT_TYPES = [
  "HEADSHOT",
  "FULL_BODY",
  "PROFILE",
  "THREE_QUARTER",
  "DIGITALS",
] as const;
export type TypedShotType = (typeof TYPED_SHOT_TYPES)[number];

export function isTypedShotType(value: unknown): value is TypedShotType {
  return (
    typeof value === "string" &&
    (TYPED_SHOT_TYPES as readonly string[]).includes(value)
  );
}

export const MediaUploadPurposeValues = ["ASSET", "THUMBNAIL", "TAPE"] as const;
export type MediaUploadPurpose = (typeof MediaUploadPurposeValues)[number];

export const CreateUploadUrlInput = z
  .object({
    kind: z.enum(MediaKindValues),
    contentType: z.string().trim().min(1).max(120),
    sizeBytes: z.number().int().positive().max(MEDIA_MAX_VIDEO_BYTES),
    purpose: z.enum(MediaUploadPurposeValues).default("ASSET"),
    // Phase 4: the typed comp-card slot this upload is destined for, so the
    // presign can apply the same gallery-cap exemption `register` does —
    // replacing an occupied slot supersedes the old asset, so it is
    // net-zero and must not be refused at the cap (review finding).
    shotType: z.enum(ShotTypeValues).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.purpose === "TAPE") {
      if (data.kind !== "VIDEO") {
        ctx.addIssue({
          code: "custom",
          path: ["kind"],
          message: "tapes must be VIDEO kind",
        });
      }
      if (
        !(MEDIA_ALLOWED_VIDEO_TYPES as readonly string[]).includes(
          data.contentType,
        )
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["contentType"],
          message: "tapes require a video content type",
        });
      }
      // sizeBytes ≤ MEDIA_MAX_VIDEO_BYTES already enforced by the base schema.
      return;
    }
    if (data.purpose !== "THUMBNAIL") return;
    if (data.kind !== "IMAGE") {
      ctx.addIssue({
        code: "custom",
        path: ["kind"],
        message: "thumbnails must be IMAGE kind",
      });
    }
    if (data.sizeBytes > MEDIA_MAX_THUMB_BYTES) {
      ctx.addIssue({
        code: "custom",
        path: ["sizeBytes"],
        message: `thumbnails are capped at ${MEDIA_MAX_THUMB_BYTES} bytes`,
      });
    }
  });
export type CreateUploadUrlInput = z.infer<typeof CreateUploadUrlInput>;

export const CreateUploadUrlResponse = z.object({
  key: z.string(),
  uploadUrl: z.string().url(),
  // Q1.6 (QA F-17): absent for private purposes (TAPE). Tapes are reachable
  // only through short-lived signed URLs minted on the read path.
  publicUrl: z.string().url().optional(),
  expiresAt: z.string().datetime(),
  headers: z.record(z.string()),
});
export type CreateUploadUrlResponse = z.infer<typeof CreateUploadUrlResponse>;

export const RegisterMediaInput = z
  .object({
    key: z.string().trim().min(1),
    kind: z.enum(MediaKindValues),
    isPrimary: z.boolean().default(false),
    durationMs: z
      .number()
      .int()
      .positive()
      .max(MEDIA_MAX_VIDEO_DURATION_MS)
      .optional(),
    sizeBytes: z.number().int().positive().optional(),
    mimeType: z.string().trim().min(1).max(120).optional(),
    // For AUDIO assets only: which dialect this voice sample demonstrates.
    // Required when kind === 'AUDIO'; rejected for IMAGE/VIDEO so the
    // dialect field stays meaningful.
    dialect: z.enum(DialectValues).optional(),
    // For IMAGE/VIDEO assets: key of a previously-uploaded thumbnail
    // (uploaded with purpose THUMBNAIL) — video poster or downsized image
    // for grid/avatar surfaces. Resolved to thumbUrl on register.
    thumbKey: z.string().trim().min(1).optional(),
    // ON-SET Phase 3: wizard photo slots. Optional typed shot + the
    // self-declared capture date (month precision in the UI; stored as a
    // full timestamp; service rejects future dates). IMAGE-only until
    // Phase 4's typed-gallery pass adds slot semantics + backfill.
    shotType: z.enum(ShotTypeValues).optional(),
    capturedAt: z.string().datetime().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.kind !== "IMAGE" && data.shotType) {
      ctx.addIssue({
        code: "custom",
        path: ["shotType"],
        message: "shotType only applies to IMAGE assets",
      });
    }
    if (data.kind !== "IMAGE" && data.capturedAt) {
      ctx.addIssue({
        code: "custom",
        path: ["capturedAt"],
        message: "capturedAt only applies to IMAGE assets",
      });
    }
    if (data.kind === "AUDIO" && !data.dialect) {
      ctx.addIssue({
        code: "custom",
        path: ["dialect"],
        message: "dialect is required for AUDIO assets",
      });
    }
    if (data.kind !== "AUDIO" && data.dialect) {
      ctx.addIssue({
        code: "custom",
        path: ["dialect"],
        message: "dialect only applies to AUDIO assets",
      });
    }
    if (data.kind === "AUDIO" && data.thumbKey) {
      ctx.addIssue({
        code: "custom",
        path: ["thumbKey"],
        message: "thumbKey only applies to IMAGE and VIDEO assets",
      });
    }
  });
export type RegisterMediaInput = z.infer<typeof RegisterMediaInput>;

// Full-array replace of the caller's gallery order. `ids` must be exactly
// the set of the talent's active IMAGE+VIDEO asset ids — index in the
// array becomes the asset's position.
export const ReorderMediaInput = z.object({
  ids: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(MEDIA_MAX_GALLERY_ASSETS_PER_TALENT),
});
export type ReorderMediaInput = z.infer<typeof ReorderMediaInput>;

export const MediaAssetView = z.object({
  id: z.string(),
  kind: z.enum(MediaKindValues),
  url: z.string().url(),
  thumbUrl: z.string().url().nullable(),
  durationMs: z.number().int().nullable(),
  sizeBytes: z.number().int().nullable(),
  mimeType: z.string().nullable(),
  isPrimary: z.boolean(),
  // ON-SET Phase 4: the profile's designated showreel (VIDEO only, at most
  // one active per talent — first registered video auto-designates).
  isShowreel: z.boolean(),
  dialect: z.enum(DialectValues).nullable(),
  shotType: z.enum(ShotTypeValues).nullable(),
  capturedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type MediaAssetView = z.infer<typeof MediaAssetView>;
