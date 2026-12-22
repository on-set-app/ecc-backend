import { Injectable } from "@nestjs/common";
import { Prisma, type MediaAsset } from "@prisma/client";

import {
  SHOT_TYPE_LIMITS,
  shotSlotEntry,
  shotTypeLimit,
  type LimitedShotType,
  type ShotType,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { MediaSlotFullError } from "../../common/errors/domain-errors";
import { isUniqueViolation } from "../../common/errors/prisma-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { syncReadyTabs } from "../talent/helpers/readiness";

// The gallery is IMAGE + VIDEO. The filter keeps the AUDIO voice sample (UX
// phase B3b; one per talent, outside the gallery) out of every gallery list,
// count and ordering.
const GALLERY_KINDS = ["IMAGE", "VIDEO"] as const;

// Typed comp-card slot list is shared (shared/dto/media.ts) — the service
// needs the same set to exempt slot replacement from the gallery cap.
//
// Talent profile phase (B4): the showreel and the NATURAL / DIGITALS counts
// are readiness inputs, so every transaction below that can move them
// (register, delete, showreel, intro, relabel) ends with syncReadyTabs.

/**
 * Talent profile phase (B1): serialises one talent's gallery writes that
 * count, move a flag or delete (register, intro, showreel, relabel, remove),
 * so a slot limit, the one-intro rule or the showreel self-heal is decided
 * against settled rows. FOR NO KEY UPDATE,
 * like the block list's lock (talent-block.repository.ts): the MediaAsset
 * insert's foreign-key check takes FOR KEY SHARE on the same row, which this
 * does not block.
 */
async function lockTalent(
  tx: Prisma.TransactionClient,
  talentId: string,
): Promise<void> {
  await tx.$queryRaw(
    Prisma.sql`SELECT "id" FROM "TalentProfile" WHERE "id" = ${talentId} FOR NO KEY UPDATE`,
  );
}

/**
 * The partial unique indexes (one live showreel, one live intro) are the
 * backstop for any writer that skips lockTalent. A loser of that race runs
 * once more and then sees the winner's committed row.
 */
async function retryOnUniqueViolation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    return run();
  }
}

function isLimitedShotType(value: unknown): value is LimitedShotType {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(SHOT_TYPE_LIMITS, value)
  );
}

@Injectable()
export class MediaRepository {
  constructor(private readonly prisma: PrismaService) {}

  listActiveGalleryByTalent(talentId: string): Promise<MediaAsset[]> {
    return this.prisma.mediaAsset.findMany({
      where: { talentId, deletedAt: null, kind: { in: [...GALLERY_KINDS] } },
      // Talent-controlled order; createdAt tie-break keeps legacy rows
      // (all position 0 before the backfill migration) stable.
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    });
  }

  /** Gallery cap counts IMAGE + VIDEO only. */
  countActiveGalleryByTalent(talentId: string): Promise<number> {
    return this.prisma.mediaAsset.count({
      where: { talentId, deletedAt: null, kind: { in: [...GALLERY_KINDS] } },
    });
  }

  /**
   * Active photos occupying one typed comp-card slot. Non-zero means an
   * upload into that slot will supersede rather than add, so the gallery
   * cap must not refuse it.
   */
  countActiveBySlot(talentId: string, shotType: ShotType): Promise<number> {
    return this.prisma.mediaAsset.count({
      where: { talentId, deletedAt: null, kind: "IMAGE", shotType },
    });
  }

  findById(id: string): Promise<MediaAsset | null> {
    return this.prisma.mediaAsset.findUnique({ where: { id } });
  }

  /** Q1.6 (QA F-05): one object, one gallery row. */
  findActiveByUrl(talentId: string, url: string): Promise<MediaAsset | null> {
    return this.prisma.mediaAsset.findFirst({
      where: { talentId, url, deletedAt: null },
    });
  }

  /**
   * `opts.addToSlot` (talent profile phase, B1) picks how a DIGITALS photo
   * enters its slot; see shotSlotEntry in shared/dto/media.ts.
   */
  async createAndEnforcePrimary(
    talentId: string,
    data: Omit<Prisma.MediaAssetUncheckedCreateInput, "talentId">,
    opts: { addToSlot?: boolean } = {},
  ): Promise<MediaAsset> {
    return retryOnUniqueViolation(() =>
      this.prisma.$transaction((tx) =>
        this.createInTx(tx, talentId, data, opts.addToSlot === true),
      ),
    );
  }

  /**
   * UX phase B3b: register the talent's one voice sample. Under the talent
   * lock it supersedes (soft-deletes) every live AUDIO row: the voice
   * sample, and any retired dialect sample the round-3 sweep missed. Their
   * URLs come back so the caller can drop the objects once this commits.
   * Outside the gallery: no position, no flags, no ready-tab change. The
   * partial unique index MediaAsset_talentId_voice_key is the backstop.
   */
  async createVoiceSample(
    talentId: string,
    data: Omit<Prisma.MediaAssetUncheckedCreateInput, "talentId">,
  ): Promise<{ asset: MediaAsset; supersededUrls: string[] }> {
    return retryOnUniqueViolation(() =>
      this.prisma.$transaction(async (tx) => {
        await lockTalent(tx, talentId);
        const live = await tx.mediaAsset.findMany({
          where: { talentId, kind: "AUDIO", deletedAt: null },
          select: { id: true, url: true },
        });
        if (live.length > 0) {
          await tx.mediaAsset.updateMany({
            where: { id: { in: live.map((m) => m.id) } },
            data: { deletedAt: new Date() },
          });
        }
        const asset = await tx.mediaAsset.create({
          data: { ...data, talentId },
        });
        return { asset, supersededUrls: live.map((m) => m.url) };
      }),
    );
  }

  private async createInTx(
    tx: Prisma.TransactionClient,
    talentId: string,
    data: Omit<Prisma.MediaAssetUncheckedCreateInput, "talentId">,
    addToSlot: boolean,
  ): Promise<MediaAsset> {
    await lockTalent(tx, talentId);
    const entry =
      data.kind === "IMAGE" ? shotSlotEntry(data.shotType, addToSlot) : "FREE";
    // Talent profile phase (B1): an add to a counted slot (SHOT_TYPE_LIMITS)
    // refuses the photo past its limit. Counted under the talent lock, so
    // two concurrent uploads cannot both take the last place.
    if (entry === "ADD" && isLimitedShotType(data.shotType)) {
      const max = SHOT_TYPE_LIMITS[data.shotType];
      const held = await tx.mediaAsset.count({
        where: {
          talentId,
          kind: "IMAGE",
          shotType: data.shotType,
          deletedAt: null,
        },
      });
      if (held >= max) throw new MediaSlotFullError(data.shotType, max);
    }
    if (data.isPrimary) {
      await tx.mediaAsset.updateMany({
        where: { talentId, isPrimary: true, deletedAt: null },
        data: { isPrimary: false },
      });
    }
    // One IMAGE per typed comp-card slot — a new upload supersedes
    // (soft-deletes) the asset already in it. OTHER (portfolio) and
    // untyped legacy images are exempt and only bounded by the gallery cap.
    let inheritPrimary = false;
    let inheritPosition: number | null = null;
    if (entry === "REPLACE") {
      const superseded = await tx.mediaAsset.findMany({
        where: {
          talentId,
          kind: "IMAGE",
          shotType: data.shotType,
          deletedAt: null,
        },
        select: { isPrimary: true },
      });
      // Replacing the slot that happened to be the cover photo must not
      // leave the profile with no cover at all — the flag rides across to
      // the replacement. Without this, refreshing your headshot silently
      // blanked primaryPhotoUrl everywhere (review finding).
      inheritPrimary = superseded.some((asset) => asset.isPrimary);
      await tx.mediaAsset.updateMany({
        where: {
          talentId,
          kind: "IMAGE",
          shotType: data.shotType,
          deletedAt: null,
        },
        data: { deletedAt: new Date() },
      });
    } else if (entry === "REPLACE_FIRST") {
      // Talent profile phase (B1): a DIGITALS upload from a build that shows
      // one digital replaces the one it shows, the first active digital in
      // gallery order (as listActiveGalleryByTalent sorts), and takes its
      // place, so that build's cell shows the new photo. The other digitals
      // stay. Net-zero, so never refused as full.
      const shown = await tx.mediaAsset.findFirst({
        where: {
          talentId,
          kind: "IMAGE",
          shotType: data.shotType,
          deletedAt: null,
        },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true, isPrimary: true, position: true },
      });
      if (shown) {
        inheritPrimary = shown.isPrimary;
        inheritPosition = shown.position;
        await tx.mediaAsset.update({
          where: { id: shown.id },
          data: { deletedAt: new Date() },
        });
      }
    }
    // Talent profile phase (B1): a video registered as the intro takes the
    // flag from the previous intro.
    const isIntro = data.kind === "VIDEO" && data.isIntro === true;
    if (isIntro) {
      await tx.mediaAsset.updateMany({
        where: { talentId, isIntro: true, deletedAt: null },
        data: { isIntro: false },
      });
    }
    // Auto-designate the showreel: the talent's first active VIDEO
    // becomes the showreel without an extra tap. Later videos leave the
    // flag alone (POST /media/:id/showreel reassigns it explicitly). An
    // intro is never the showreel.
    let isShowreel = data.isShowreel === true && !isIntro;
    if (data.kind === "VIDEO" && !isShowreel && !isIntro) {
      const activeShowreels = await tx.mediaAsset.count({
        where: { talentId, isShowreel: true, deletedAt: null },
      });
      isShowreel = activeShowreels === 0;
    }
    // New gallery assets append at the end of the talent's order (a
    // replaced digital's successor takes its place instead).
    const position = inheritPosition ?? (await this.nextPosition(tx, talentId));
    const created = await tx.mediaAsset.create({
      data: {
        ...data,
        talentId,
        position,
        isShowreel,
        isIntro,
        isPrimary: data.isPrimary === true || inheritPrimary,
      },
    });
    await syncReadyTabs(tx, talentId);
    return created;
  }

  /**
   * Full-order rewrite: index in `ids` becomes the asset's position.
   * Caller (service) has already validated that `ids` is exactly the
   * talent's active gallery id set; talentId in the WHERE is defense in
   * depth against races with concurrent deletes.
   */
  async reorder(talentId: string, ids: readonly string[]): Promise<void> {
    // Talent lock first, like every other multi-row media write, so a
    // reorder can't deadlock against a delete that promotes a showreel
    // (both touch two rows of the same talent).
    await this.prisma.$transaction(async (tx) => {
      await lockTalent(tx, talentId);
      for (const [index, id] of ids.entries()) {
        await tx.mediaAsset.updateMany({
          where: { id, talentId, deletedAt: null },
          data: { position: index },
        });
      }
    });
  }

  /** Demote any current primary and promote `id`, atomically. */
  async setPrimary(talentId: string, id: string): Promise<void> {
    // Talent lock first, for the same reason as reorder.
    await this.prisma.$transaction(async (tx) => {
      await lockTalent(tx, talentId);
      await tx.mediaAsset.updateMany({
        where: { talentId, isPrimary: true, deletedAt: null, NOT: { id } },
        data: { isPrimary: false },
      });
      await tx.mediaAsset.updateMany({
        where: { id, talentId, deletedAt: null },
        data: { isPrimary: true },
      });
    });
  }

  private async nextPosition(
    tx: Prisma.TransactionClient,
    talentId: string,
  ): Promise<number> {
    const max = await tx.mediaAsset.aggregate({
      where: {
        talentId,
        deletedAt: null,
        kind: { in: [...GALLERY_KINDS] },
      },
      _max: { position: true },
    });
    return (max._max.position ?? -1) + 1;
  }

  /**
   * Talent profile phase (B1): re-read the target under the talent lock, so
   * a target deleted since the service's ownership check answers 404 before
   * anything is written. Every media delete takes the same lock, so none can
   * land after this read; the count check in setFlagOnTarget still rolls the
   * whole flag move back if a writer that skips the lock does.
   */
  private async assertLiveVideo(
    tx: Prisma.TransactionClient,
    talentId: string,
    id: string,
  ): Promise<void> {
    const target = await tx.mediaAsset.findFirst({
      where: { id, talentId, deletedAt: null, kind: "VIDEO" },
      select: { id: true },
    });
    if (!target) throw new NotFoundError("Media asset not found");
  }

  /**
   * Demote any current showreel and promote `id`, atomically. A video is the
   * intro or the showreel, never both: promoting the intro clears its intro
   * flag (talent profile phase, B1). If `id` is no longer a live video of the
   * talent when its flag is set, the whole transaction rolls back (404) and
   * the current showreel stays.
   */
  async setShowreel(talentId: string, id: string): Promise<void> {
    await retryOnUniqueViolation(() =>
      this.prisma.$transaction(async (tx) => {
        await lockTalent(tx, talentId);
        await this.assertLiveVideo(tx, talentId, id);
        await tx.mediaAsset.updateMany({
          where: { talentId, isShowreel: true, deletedAt: null, NOT: { id } },
          data: { isShowreel: false },
        });
        await setFlagOnTarget(tx, talentId, id, {
          isShowreel: true,
          isIntro: false,
        });
        await syncReadyTabs(tx, talentId);
      }),
    );
  }

  /**
   * Talent profile phase (B1): make `id` the intro, atomically. The previous
   * intro is cleared, and so is `id`'s showreel flag (no other video is
   * promoted). Under the talent lock plus the partial unique index, two
   * concurrent designations end with exactly one intro: the later one. If
   * `id` is no longer a live video of the talent when its flag is set, the
   * whole transaction rolls back (404) and the previous intro stays.
   */
  async setIntro(talentId: string, id: string): Promise<MediaAsset | null> {
    return retryOnUniqueViolation(() =>
      this.prisma.$transaction(async (tx) => {
        await lockTalent(tx, talentId);
        await this.assertLiveVideo(tx, talentId, id);
        await tx.mediaAsset.updateMany({
          where: { talentId, isIntro: true, deletedAt: null, NOT: { id } },
          data: { isIntro: false },
        });
        await setFlagOnTarget(tx, talentId, id, {
          isIntro: true,
          isShowreel: false,
        });
        // B4: taking the showreel flag off can take the showreel item away.
        await syncReadyTabs(tx, talentId);
        return tx.mediaAsset.findUnique({ where: { id } });
      }),
    );
  }

  /** Talent profile phase (B1): clear `id`'s intro flag (idempotent). */
  async clearIntro(talentId: string, id: string): Promise<MediaAsset | null> {
    await this.prisma.mediaAsset.updateMany({
      where: { id, talentId, isIntro: true },
      data: { isIntro: false },
    });
    return this.prisma.mediaAsset.findUnique({ where: { id } });
  }

  /**
   * Talent profile phase (B1): relabel a photo (PATCH /media/:id). Never
   * deletes: moving into a slot that already holds its limit (1 for a
   * one-per-slot type) throws MediaSlotFullError. Keeping the same shot type
   * is not a move and is never refused.
   */
  async relabel(
    talentId: string,
    id: string,
    data: { shotType?: ShotType | null; capturedAt?: Date | null },
  ): Promise<MediaAsset | null> {
    return this.prisma.$transaction(async (tx) => {
      await lockTalent(tx, talentId);
      const current = await tx.mediaAsset.findFirst({
        where: { id, talentId, deletedAt: null },
      });
      if (!current) return null;
      const target = data.shotType;
      if (target && target !== current.shotType) {
        const max = shotTypeLimit(target);
        if (max !== null) {
          const held = await tx.mediaAsset.count({
            where: {
              talentId,
              kind: "IMAGE",
              shotType: target,
              deletedAt: null,
              NOT: { id },
            },
          });
          if (held >= max) throw new MediaSlotFullError(target, max);
        }
      }
      const updated = await tx.mediaAsset.update({
        where: { id },
        data: {
          ...(data.shotType !== undefined && { shotType: data.shotType }),
          ...(data.capturedAt !== undefined && { capturedAt: data.capturedAt }),
        },
      });
      if (data.shotType !== undefined) await syncReadyTabs(tx, talentId);
      return updated;
    });
  }

  /**
   * Soft-delete a live asset of the talent, in one transaction with what
   * depends on it: removing the showreel promotes the oldest remaining
   * VIDEO (promoteOldestVideoInTx), and (B4) the ready tabs are recomputed
   * after that. The talent lock serialises it with the other media writes,
   * and the decision to promote is taken from the row as read under that
   * lock. Null when the asset was already gone (a concurrent delete won).
   */
  async remove(talentId: string, id: string): Promise<MediaAsset | null> {
    return this.prisma.$transaction(async (tx) => {
      await lockTalent(tx, talentId);
      const current = await tx.mediaAsset.findFirst({
        where: { id, talentId, deletedAt: null },
      });
      if (!current) return null;
      const deletedAt = new Date();
      const removed = await tx.mediaAsset.updateMany({
        where: { id, talentId, deletedAt: null },
        data: { deletedAt },
      });
      if (removed.count !== 1) return null;
      if (current.isShowreel) await promoteOldestVideoInTx(tx, talentId);
      // B4: after the promotion, so a promoted video counts as the showreel.
      await syncReadyTabs(tx, talentId);
      return { ...current, deletedAt };
    });
  }
}

/**
 * Talent profile phase (B1): set a flag on the target, guarded so it only
 * lands on a live VIDEO of the talent. Anything else (a writer that skipped
 * the talent lock deleted it after assertLiveVideo) throws 404, which rolls
 * the whole transaction back, the clearing of the previous flag included.
 */
async function setFlagOnTarget(
  tx: Prisma.TransactionClient,
  talentId: string,
  id: string,
  data: Prisma.MediaAssetUpdateManyMutationInput,
): Promise<void> {
  const set = await tx.mediaAsset.updateMany({
    where: { id, talentId, deletedAt: null, kind: "VIDEO" },
    data,
  });
  if (set.count !== 1) throw new NotFoundError("Media asset not found");
}

/**
 * Self-heal after a showreel video is removed: if no active showreel is
 * left, promote the talent's oldest remaining active VIDEO (mirrors the
 * migration's auto-designation of the oldest video). No-op when a showreel
 * still exists or the talent has no videos left. The intro is never
 * promoted (talent profile phase, B1). The caller holds the talent lock.
 */
async function promoteOldestVideoInTx(
  tx: Prisma.TransactionClient,
  talentId: string,
): Promise<void> {
  const activeShowreels = await tx.mediaAsset.count({
    where: { talentId, isShowreel: true, deletedAt: null },
  });
  if (activeShowreels > 0) return;
  const oldest = await tx.mediaAsset.findFirst({
    where: { talentId, kind: "VIDEO", isIntro: false, deletedAt: null },
    orderBy: { createdAt: "asc" },
  });
  if (!oldest) return;
  await tx.mediaAsset.update({
    where: { id: oldest.id },
    data: { isShowreel: true },
  });
}
