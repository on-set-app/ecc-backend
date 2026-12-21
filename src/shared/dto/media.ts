import { z } from "zod";
import { MediaKindValues, ShotTypeValues, type ShotType } from "../enums";

// Gallery cap counts the active IMAGE + VIDEO assets. The AUDIO voice sample
// (UX phase B3b) is not in the gallery and not counted: one per talent.
export const MEDIA_MAX_GALLERY_ASSETS_PER_TALENT = 15;
export const MEDIA_MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MEDIA_MAX_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB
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

// UX phase B3b: the voice sample. One live AUDIO asset per talent; a new one
// replaces it. Its length is bounded like a video's (RegisterMediaInput
// durationMs, MEDIA_MAX_VIDEO_DURATION_MS). audio/x-m4a is what iOS file
// pickers report for an .m4a file.
export const MEDIA_MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB
export const MEDIA_ALLOWED_AUDIO_TYPES = [
  "audio/mp4",
  "audio/x-m4a",
  "audio/mpeg",
  "audio/aac",
] as const;

// Video poster thumbnails: client-generated JPEG uploaded alongside the
// video. Never becomes a MediaAsset row (doesn't count toward the gallery
// cap); its key lives under the `thumb/` segment and is referenced via
// RegisterMediaInput.thumbKey.
export const MEDIA_THUMB_KEY_SEGMENT = "thumb";
export const MEDIA_MAX_THUMB_BYTES = 1 * 1024 * 1024; // 1 MB

// Typed comp-card slots are one-per-slot: registering a new IMAGE with one
// of these shotTypes supersedes (soft-deletes) the previous active asset of
// the same slot, so a replacement is net-zero against the gallery cap.
// OTHER (portfolio) stays unlimited within the cap. Talent profile phase
// (B1): DIGITALS left this list. It is counted (SHOT_TYPE_LIMITS) when the
// client adds to it, and otherwise replaces one photo (shotSlotEntry).
export const TYPED_SHOT_TYPES = [
  "HEADSHOT",
  "FULL_BODY",
  "PROFILE",
  "THREE_QUARTER",
] as const;
export type TypedShotType = (typeof TYPED_SHOT_TYPES)[number];

export function isTypedShotType(value: unknown): value is TypedShotType {
  return (
    typeof value === "string" &&
    (TYPED_SHOT_TYPES as readonly string[]).includes(value)
  );
}

// Talent profile phase (B1): counted slots. A talent keeps up to this many
// active photos of the type (a Modeling tab needs 4 digitals, Commercial 3
// natural photos); one more added is refused with 409 MEDIA_SLOT_FULL
// {shotType, max}. Within the gallery cap. DIGITALS adds only when the
// client says so (addToSlot); see shotSlotEntry.
export const SHOT_TYPE_LIMITS = {
  DIGITALS: 4,
  NATURAL: 6,
} as const satisfies Partial<Record<ShotType, number>>;
export type LimitedShotType = keyof typeof SHOT_TYPE_LIMITS;

/** The most active photos of `shotType` a talent may hold, or null (no cap). */
export function shotTypeLimit(
  shotType: ShotType | null | undefined,
): number | null {
  if (!shotType) return null;
  if (isTypedShotType(shotType)) return 1;
  return Object.prototype.hasOwnProperty.call(SHOT_TYPE_LIMITS, shotType)
    ? SHOT_TYPE_LIMITS[shotType as LimitedShotType]
    : null;
}

/**
 * How a new photo enters its shot slot (talent profile phase, B1):
 *   - REPLACE: a typed slot (TYPED_SHOT_TYPES). It supersedes every active
 *     photo of the type.
 *   - REPLACE_FIRST: DIGITALS without addToSlot, which is what every build
 *     before B1 sends (they show one digital). It supersedes the digital
 *     such a build shows, the first active one by position then createdAt,
 *     and takes its place in the order. Never refused as full.
 *   - ADD: a counted slot, refused past SHOT_TYPE_LIMITS: NATURAL always
 *     (no older build sends it), DIGITALS with addToSlot.
 *   - FREE: OTHER or no shot type; only the gallery cap applies.
 * addToSlot only matters for DIGITALS and is ignored for every other type.
 * Applies to IMAGE only.
 */
export type ShotSlotEntry = "REPLACE" | "REPLACE_FIRST" | "ADD" | "FREE";

export function shotSlotEntry(
  shotType: ShotType | null | undefined,
  addToSlot?: boolean,
): ShotSlotEntry {
  if (!shotType) return "FREE";
  if (isTypedShotType(shotType)) return "REPLACE";
  if (shotType === "DIGITALS") {
    return addToSlot === true ? "ADD" : "REPLACE_FIRST";
  }
  return Object.prototype.hasOwnProperty.call(SHOT_TYPE_LIMITS, shotType)
    ? "ADD"
    : "FREE";
}

// Self-tape removed (simplification): "TAPE" is no longer a purpose, so a
// presign for one answers 400 and no new tape object can reach storage.
export const MediaUploadPurposeValues = ["ASSET", "THUMBNAIL"] as const;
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
    // Talent profile phase (B1): see RegisterMediaInput.addToSlot. Only an
    // add is checked against a full slot here.
    addToSlot: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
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
  // Every remaining purpose is public media. (It was absent for the removed
  // private TAPE purpose; clients that still treat it as optional are fine.)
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
    durationMs: z
      .number()
      .int()
      .positive()
      .max(MEDIA_MAX_VIDEO_DURATION_MS)
      .optional(),
    sizeBytes: z.number().int().positive().optional(),
    mimeType: z.string().trim().min(1).max(120).optional(),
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
    // Talent profile phase (B1): register this video as the intro (the
    // previous intro is cleared). VIDEO only; an intro is never
    // auto-designated as the showreel.
    isIntro: z.boolean().optional(),
    // Talent profile phase (B1): true adds a DIGITALS photo (up to
    // SHOT_TYPE_LIMITS.DIGITALS, then 409 MEDIA_SLOT_FULL). Absent or false
    // replaces the first digital, as builds before B1 expect. Ignored for
    // every other shot type (see shotSlotEntry).
    addToSlot: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    // UX phase B3b: a voice sample is never the cover and has no poster.
    if (data.kind === "AUDIO" && data.isPrimary) {
      ctx.addIssue({
        code: "custom",
        path: ["isPrimary"],
        message: "isPrimary does not apply to AUDIO assets",
      });
    }
    if (data.kind === "AUDIO" && data.thumbKey) {
      ctx.addIssue({
        code: "custom",
        path: ["thumbKey"],
        message: "thumbKey only applies to IMAGE and VIDEO assets",
      });
    }
    if (data.kind !== "VIDEO" && data.isIntro) {
      ctx.addIssue({
        code: "custom",
        path: ["isIntro"],
        message: "isIntro only applies to VIDEO assets",
      });
    }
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
  });
export type RegisterMediaInput = z.infer<typeof RegisterMediaInput>;

// Talent profile phase (B1): PATCH /v1/media/:id relabels a photo (IMAGE
// only, owner only). Absent leaves a value, null clears it. Moving into a
// full slot is 409 MEDIA_SLOT_FULL; a relabel never deletes a photo.
export const UpdateMediaInput = z.object({
  shotType: z.enum(ShotTypeValues).nullable().optional(),
  capturedAt: z.string().datetime().nullable().optional(),
});
export type UpdateMediaInput = z.infer<typeof UpdateMediaInput>;

// Full-array replace of the caller's gallery order. `ids` must be exactly
// the set of the talent's active asset ids — index in the array becomes the
// asset's position.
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
  // Talent profile phase (B1): the intro video (VIDEO only, at most one
  // active per talent, never also the showreel). Optional on the wire so a
  // client parsing an older server still works.
  isIntro: z.boolean().optional(),
  shotType: z.enum(ShotTypeValues).nullable(),
  capturedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type MediaAssetView = z.infer<typeof MediaAssetView>;
