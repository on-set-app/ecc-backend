import { Injectable } from "@nestjs/common";
import type { MediaAsset } from "@prisma/client";
import { ulid } from "ulid";

import {
  MEDIA_ALLOWED_AUDIO_TYPES,
  MEDIA_ALLOWED_IMAGE_TYPES,
  MEDIA_ALLOWED_VIDEO_TYPES,
  MEDIA_MAX_AUDIO_BYTES,
  MEDIA_MAX_GALLERY_ASSETS_PER_TALENT,
  MEDIA_MAX_IMAGE_BYTES,
  MEDIA_MAX_THUMB_BYTES,
  MEDIA_MAX_VIDEO_BYTES,
  MEDIA_THUMB_KEY_SEGMENT,
  SHOT_TYPE_LIMITS,
  shotSlotEntry,
  type CreateUploadUrlInput,
  type CreateUploadUrlResponse,
  type LimitedShotType,
  type MediaAssetView,
  type MediaKind,
  type RegisterMediaInput,
  type ReorderMediaInput,
  type ShotType,
  type UpdateMediaInput,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import {
  MediaAlreadyRegisteredError,
  MediaCapturedAtInvalidError,
  MediaContentTypeUnsupportedError,
  MediaIntroInvalidKindError,
  MediaLimitReachedError,
  MediaNotOwnedError,
  MediaOrderInvalidError,
  MediaPrimaryInvalidKindError,
  MediaShotTypeInvalidKindError,
  MediaShowreelInvalidKindError,
  MediaSlotFullError,
  MediaTooLargeError,
  MediaUploadMismatchError,
  MediaUploadMissingError,
} from "../../common/errors/domain-errors";
import { R2Service, type ObjectHead } from "../../infra/media/r2.service";
import { TalentRepository } from "../talent/talent.repository";
import { TalentService } from "../talent/talent.service";

import { toMediaAssetView } from "./media.mapper";
import { MediaRepository } from "./media.repository";

const ALLOWED_TYPES: Record<MediaKind, readonly string[]> = {
  IMAGE: MEDIA_ALLOWED_IMAGE_TYPES,
  VIDEO: MEDIA_ALLOWED_VIDEO_TYPES,
  // UX phase B3b: the voice sample.
  AUDIO: MEDIA_ALLOWED_AUDIO_TYPES,
};

const MAX_BYTES: Record<MediaKind, number> = {
  IMAGE: MEDIA_MAX_IMAGE_BYTES,
  VIDEO: MEDIA_MAX_VIDEO_BYTES,
  AUDIO: MEDIA_MAX_AUDIO_BYTES,
};

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/mpeg": "mp3",
  "audio/aac": "aac",
};

/**
 * UX phase B3b: `key` is `prefix` plus one flat name, as the presign makes
 * it (the project cover and producer logo keys' rule).
 */
function isFlatKey(key: string, prefix: string): boolean {
  const rest = key.startsWith(prefix) ? key.slice(prefix.length) : null;
  return (
    rest !== null &&
    rest.length > 0 &&
    !rest.includes("/") &&
    !rest.startsWith(".")
  );
}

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

    const isThumb = input.purpose === "THUMBNAIL";
    if (isThumb) {
      // Thumbnails never become MediaAsset rows, so they don't count
      // toward the gallery cap. The DTO already constrains kind=IMAGE;
      // the 1MB cap is enforced here as well for defense in depth.
      if (input.sizeBytes > MEDIA_MAX_THUMB_BYTES) {
        throw new MediaTooLargeError(
          "Media too large",
          `THUMBNAIL size ${input.sizeBytes} exceeds limit ${MEDIA_MAX_THUMB_BYTES}.`,
        );
      }
    } else {
      this.assertSize(input.kind, input.sizeBytes);
      await this.assertGalleryCapacity(
        talent,
        input.kind,
        input.shotType,
        input.addToSlot,
      );
      // B1: refuse an add to a full counted slot before the upload is made;
      // register re-checks under the talent lock.
      await this.assertSlotRoom(
        talent,
        input.kind,
        input.shotType,
        input.addToSlot,
      );
    }

    const ext = EXTENSIONS[input.contentType] ?? "bin";
    const segment = isThumb
      ? MEDIA_THUMB_KEY_SEGMENT
      : input.kind.toLowerCase();
    const key = `talent/${talent}/${segment}/${ulid()}.${ext}`;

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

  async register(
    userId: string,
    input: RegisterMediaInput,
  ): Promise<MediaAssetView> {
    const talent = await this.loadTalentId(userId);

    if (!input.key.startsWith(`talent/${talent}/`)) {
      throw new MediaUploadMismatchError(
        "Upload key mismatch",
        "Registered key does not belong to this talent.",
      );
    }

    // Q1.6 (QA F-06): the key was presigned for one kind — its path segment
    // says which. A JPEG registered as VIDEO became a showreel candidate.
    const segment = input.key.split("/")[2];
    if (segment !== input.kind.toLowerCase()) {
      throw new MediaUploadMismatchError(
        "Upload key mismatch",
        `Key was presigned for ${segment ?? "an unknown kind"}, not ${input.kind}.`,
      );
    }
    // UX phase B3b: one flat name under that segment, as the presign makes
    // it (the cover and logo keys' rule): no deeper path, no "..".
    if (!isFlatKey(input.key, `talent/${talent}/${segment}/`)) {
      throw new MediaUploadMismatchError(
        "Upload key mismatch",
        "Registered key is not one this API presigned.",
      );
    }

    if (input.mimeType) {
      this.assertContentType(input.kind, input.mimeType);
    }
    if (input.sizeBytes) {
      this.assertSize(input.kind, input.sizeBytes);
    }

    // Q1.6 (QA F-07): the object must be there. A presign that was never
    // followed by a PUT registered fine and produced a tile that 404s.
    const head = await this.r2.headObject(input.key);
    if (!head.exists) {
      throw new MediaUploadMissingError(
        "Upload not found",
        "Upload the file to the presigned URL before registering it.",
      );
    }
    if (head.contentType) {
      this.assertContentType(input.kind, head.contentType);
    }

    await this.assertGalleryCapacity(
      talent,
      input.kind,
      input.shotType,
      input.addToSlot,
    );

    // Poster thumbnails are uploaded under the talent's thumb/ segment;
    // the same prefix-ownership rule as the main key applies (UX phase B3b:
    // and the same flat-name rule).
    if (
      input.thumbKey &&
      !isFlatKey(input.thumbKey, `talent/${talent}/${MEDIA_THUMB_KEY_SEGMENT}/`)
    ) {
      throw new MediaUploadMismatchError(
        "Upload key mismatch",
        "Thumbnail key does not belong to this talent.",
      );
    }
    // UX phase B3b: a poster is optional, so one that was never uploaded is
    // left out rather than refusing the asset (builds upload it first).
    const thumbUrl =
      input.thumbKey && (await this.r2.headObject(input.thumbKey)).exists
        ? this.r2.publicUrlFor(input.thumbKey)
        : null;

    // capturedAt is self-declared (month precision in the UI) but a photo
    // cannot have been taken in the future.
    if (input.capturedAt) this.assertCapturedAt(input.capturedAt);

    const url = this.r2.publicUrlFor(input.key);

    // Q1.6 (QA F-05): registering the same key twice produced two gallery
    // rows over one object, and the duplicate then had to appear in every
    // reorder call.
    if (await this.repo.findActiveByUrl(talent, url)) {
      throw new MediaAlreadyRegisteredError(
        "Media already registered",
        "This upload is already in your gallery.",
      );
    }

    if (input.kind === "AUDIO") {
      return this.registerVoiceSample(talent, input, url, head);
    }

    const asset = await this.repo.createAndEnforcePrimary(
      talent,
      {
        kind: input.kind,
        url,
        thumbUrl,
        isPrimary: input.isPrimary,
        durationMs: input.durationMs,
        sizeBytes: input.sizeBytes ?? head.contentLength ?? undefined,
        mimeType: input.mimeType ?? head.contentType ?? undefined,
        shotType: input.shotType ?? null,
        capturedAt: input.capturedAt ? new Date(input.capturedAt) : null,
        // B1: the DTO already refuses isIntro on anything but a VIDEO.
        isIntro: input.kind === "VIDEO" && input.isIntro === true,
      },
      // B1: DIGITALS adds only when asked; otherwise it replaces the first
      // digital, as builds before B1 expect.
      { addToSlot: input.addToSlot === true },
    );

    // Profile completeness depends on mediaCount + primaryPhotoPresent.
    // Recompute now so /talents/me reflects the new state immediately —
    // otherwise the home's progress ring stays stale until the next
    // unrelated PATCH from the client.
    await this.talentService.recomputeCompletenessForTalent(talent);

    return toMediaAssetView(asset);
  }

  /**
   * UX phase B3b: the voice sample replaces the live one. The superseded
   * objects are dropped after commit, best-effort as in remove(): a replaced
   * sample must not stay reachable at its public URL.
   */
  private async registerVoiceSample(
    talentId: string,
    input: RegisterMediaInput,
    url: string,
    head: ObjectHead,
  ): Promise<MediaAssetView> {
    const { asset, supersededUrls } = await this.repo.createVoiceSample(
      talentId,
      {
        kind: "AUDIO",
        url,
        durationMs: input.durationMs,
        sizeBytes: input.sizeBytes ?? head.contentLength ?? undefined,
        mimeType: input.mimeType ?? head.contentType ?? undefined,
      },
    );
    for (const superseded of supersededUrls) {
      // Two registers of one key can race past findActiveByUrl: never drop
      // the object the new row points at.
      if (superseded === asset.url) continue;
      await this.r2
        .deleteObject(this.keyFromUrl(superseded))
        .catch(() => undefined);
    }
    return toMediaAssetView(asset);
  }

  async remove(userId: string, id: string): Promise<void> {
    const talentId = await this.loadTalentId(userId);
    const asset = await this.repo.findById(id);
    if (!asset || asset.deletedAt)
      throw new NotFoundError("Media asset not found");
    if (asset.talentId !== talentId) {
      throw new MediaNotOwnedError("You do not own this media asset");
    }
    // One transaction under the talent lock: the soft delete, the showreel
    // self-heal (deleting the showreel must not leave the profile reel-less
    // while other videos exist, so the oldest remaining active VIDEO is
    // promoted, decided from the row as read under the lock) and (B4) the
    // ready tabs. Null: a concurrent delete of the same asset won. The asset
    // is gone, which is what this caller asked for, so it answers 204 as
    // before B1 (a double tap must not show an error) and leaves the R2
    // cleanup and the completeness recompute to the winner.
    const removed = await this.repo.remove(talentId, id);
    if (!removed) return;
    await this.r2.deleteObject(this.keyFromUrl(asset.url)).catch(() => {
      // Best-effort; soft-delete in DB is authoritative. Orphaned R2 objects
      // are swept by a scheduled reaper (see next-steps.md Phase 5).
    });
    if (asset.thumbUrl) {
      // Poster thumbnails have no DB row of their own — same best-effort
      // cleanup as the main object.
      await this.r2
        .deleteObject(this.keyFromUrl(asset.thumbUrl))
        .catch(() => undefined);
    }
    // Same rationale as register() — completeness must reflect the loss.
    await this.talentService.recomputeCompletenessForTalent(talentId);
  }

  /**
   * Full-array replace of the talent's gallery order. `input.ids` must be
   * exactly the set of active IMAGE+VIDEO asset ids — anything else
   * (missing, foreign, duplicate, deleted, the AUDIO voice sample) is
   * rejected so a stale client refetches instead of silently corrupting the
   * order.
   */
  async reorder(
    userId: string,
    input: ReorderMediaInput,
  ): Promise<MediaAssetView[]> {
    const talentId = await this.loadTalentId(userId);
    const current = await this.repo.listActiveGalleryByTalent(talentId);

    const currentIds = new Set(current.map((a) => a.id));
    const proposed = new Set(input.ids);
    const setsMatch =
      input.ids.length === current.length &&
      proposed.size === input.ids.length &&
      [...currentIds].every((id) => proposed.has(id));
    if (!setsMatch) {
      throw new MediaOrderInvalidError(
        "Gallery order rejected",
        "ids must be exactly the set of your active gallery assets.",
      );
    }

    await this.repo.reorder(talentId, input.ids);
    const reordered = await this.repo.listActiveGalleryByTalent(talentId);
    return reordered.map(toMediaAssetView);
  }

  /** Set an IMAGE asset as the profile cover (primary photo). */
  async setPrimary(userId: string, id: string): Promise<void> {
    const talentId = await this.loadTalentId(userId);
    const asset = await this.repo.findById(id);
    if (!asset || asset.deletedAt)
      throw new NotFoundError("Media asset not found");
    if (asset.talentId !== talentId) {
      throw new MediaNotOwnedError("You do not own this media asset");
    }
    if (asset.kind !== "IMAGE") {
      throw new MediaPrimaryInvalidKindError(
        "Cover must be a photo",
        "Only IMAGE assets can be set as the profile cover.",
      );
    }
    await this.repo.setPrimary(talentId, id);
    // primaryPhotoPresent feeds the completeness score.
    await this.talentService.recomputeCompletenessForTalent(talentId);
  }

  /**
   * Designate a VIDEO asset as the profile showreel. Demotes the talent's
   * other active assets in the same transaction so exactly one showreel
   * exists at a time.
   */
  async setShowreel(userId: string, id: string): Promise<void> {
    const talentId = await this.loadTalentId(userId);
    const asset = await this.repo.findById(id);
    if (!asset || asset.deletedAt)
      throw new NotFoundError("Media asset not found");
    if (asset.talentId !== talentId) {
      throw new MediaNotOwnedError("You do not own this media asset");
    }
    if (asset.kind !== "VIDEO") {
      throw new MediaShowreelInvalidKindError(
        "Showreel must be a video",
        "Only VIDEO assets can be set as the profile showreel.",
      );
    }
    await this.repo.setShowreel(talentId, id);
    // The showreel item feeds the completeness score.
    await this.talentService.recomputeCompletenessForTalent(talentId);
  }

  /**
   * Talent profile phase (B1): make a VIDEO the profile intro. The previous
   * intro is cleared; if this video was the showreel, that flag is cleared
   * too and no other video is promoted.
   */
  async setIntro(userId: string, id: string): Promise<MediaAssetView> {
    const talentId = await this.loadTalentId(userId);
    const asset = await this.loadOwnedAsset(talentId, id);
    if (asset.kind !== "VIDEO") {
      throw new MediaIntroInvalidKindError(
        "Intro must be a video",
        "Only VIDEO assets can be set as the profile intro.",
      );
    }
    const updated = await this.repo.setIntro(talentId, id);
    if (!updated || updated.deletedAt) {
      throw new NotFoundError("Media asset not found");
    }
    // Taking the showreel flag off changes the showreel item.
    await this.talentService.recomputeCompletenessForTalent(talentId);
    return toMediaAssetView(updated);
  }

  /** Talent profile phase (B1): clear the intro flag (idempotent). */
  async clearIntro(userId: string, id: string): Promise<MediaAssetView> {
    const talentId = await this.loadTalentId(userId);
    await this.loadOwnedAsset(talentId, id);
    const updated = await this.repo.clearIntro(talentId, id);
    if (!updated || updated.deletedAt) {
      throw new NotFoundError("Media asset not found");
    }
    return toMediaAssetView(updated);
  }

  /**
   * Talent profile phase (B1): relabel a photo's shot type or capture date.
   * IMAGE only. Never deletes: a move into a full slot is 409
   * MEDIA_SLOT_FULL (the repository checks under the talent lock).
   */
  async update(
    userId: string,
    id: string,
    input: UpdateMediaInput,
  ): Promise<MediaAssetView> {
    const talentId = await this.loadTalentId(userId);
    const asset = await this.loadOwnedAsset(talentId, id);
    if (asset.kind !== "IMAGE") {
      throw new MediaShotTypeInvalidKindError(
        "Only photos have a shot type",
        "Shot type and capture date apply to IMAGE assets only.",
      );
    }
    if (input.capturedAt) this.assertCapturedAt(input.capturedAt);
    const updated = await this.repo.relabel(talentId, id, {
      shotType: input.shotType,
      capturedAt:
        input.capturedAt === undefined
          ? undefined
          : input.capturedAt === null
            ? null
            : new Date(input.capturedAt),
    });
    if (!updated) throw new NotFoundError("Media asset not found");
    // The typed-slot items feed the completeness score.
    if (input.shotType !== undefined) {
      await this.talentService.recomputeCompletenessForTalent(talentId);
    }
    return toMediaAssetView(updated);
  }

  async list(userId: string): Promise<MediaAssetView[]> {
    const talent = await this.loadTalentId(userId);
    const assets = await this.repo.listActiveGalleryByTalent(talent);
    return assets.map(toMediaAssetView);
  }

  private async loadTalentId(userId: string): Promise<string> {
    const profile = await this.talent.findByUserId(userId);
    if (!profile) throw new NotFoundError("Talent profile not found");
    return profile.id;
  }

  /** 404 for a missing or deleted asset, 403 MEDIA_NOT_OWNED for another talent's. */
  private async loadOwnedAsset(
    talentId: string,
    id: string,
  ): Promise<MediaAsset> {
    const asset = await this.repo.findById(id);
    if (!asset || asset.deletedAt) {
      throw new NotFoundError("Media asset not found");
    }
    if (asset.talentId !== talentId) {
      throw new MediaNotOwnedError("You do not own this media asset");
    }
    return asset;
  }

  private assertCapturedAt(iso: string): void {
    if (new Date(iso).getTime() > Date.now()) {
      throw new MediaCapturedAtInvalidError(
        "Invalid capture date",
        "capturedAt cannot be in the future.",
      );
    }
  }

  /**
   * B1: a full counted slot (SHOT_TYPE_LIMITS) refuses one more photo. Only
   * an add is checked; a DIGITALS replace (no addToSlot) is net-zero.
   */
  private async assertSlotRoom(
    talentId: string,
    kind: MediaKind,
    shotType?: ShotType,
    addToSlot?: boolean,
  ): Promise<void> {
    if (kind !== "IMAGE" || !shotType) return;
    if (shotSlotEntry(shotType, addToSlot) !== "ADD") return;
    const max = SHOT_TYPE_LIMITS[shotType as LimitedShotType];
    if ((await this.repo.countActiveBySlot(talentId, shotType)) >= max) {
      throw new MediaSlotFullError(shotType, max);
    }
  }

  /**
   * The gallery cap counts the talent's active IMAGE + VIDEO assets. The
   * AUDIO voice sample (UX phase B3b) is outside the gallery: a new one
   * replaces the old, so it is never refused here.
   */
  private async assertGalleryCapacity(
    talentId: string,
    kind: MediaKind,
    shotType?: ShotType,
    addToSlot?: boolean,
  ): Promise<void> {
    if (kind === "AUDIO") return;
    // Refreshing an occupied typed slot supersedes the asset already in it,
    // so the active count is unchanged — a talent sitting at the cap must
    // still be able to update their headshot instead of being told to
    // delete an unrelated portfolio photo first (review finding). B1: the
    // same holds for a DIGITALS replace (no addToSlot).
    const entry = shotSlotEntry(shotType, addToSlot);
    if (
      shotType &&
      kind === "IMAGE" &&
      (entry === "REPLACE" || entry === "REPLACE_FIRST") &&
      (await this.repo.countActiveBySlot(talentId, shotType)) > 0
    ) {
      return;
    }
    const count = await this.repo.countActiveGalleryByTalent(talentId);
    if (count >= MEDIA_MAX_GALLERY_ASSETS_PER_TALENT) {
      throw new MediaLimitReachedError(
        "Media limit reached",
        `Maximum ${MEDIA_MAX_GALLERY_ASSETS_PER_TALENT} gallery assets per talent.`,
      );
    }
  }

  private assertContentType(kind: MediaKind, contentType: string): void {
    if (!ALLOWED_TYPES[kind].includes(contentType)) {
      throw new MediaContentTypeUnsupportedError(
        "Unsupported content type",
        `'${contentType}' is not allowed for ${kind}.`,
      );
    }
  }

  private assertSize(kind: MediaKind, sizeBytes: number): void {
    const max = MAX_BYTES[kind];
    if (sizeBytes > max) {
      throw new MediaTooLargeError(
        "Media too large",
        `${kind} size ${sizeBytes} exceeds limit ${max}.`,
      );
    }
  }

  private keyFromUrl(url: string): string {
    const base = this.r2.publicUrlFor("");
    return url.startsWith(base) ? url.slice(base.length) : url;
  }
}
