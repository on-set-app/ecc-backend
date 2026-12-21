import type { MediaAsset } from "@prisma/client";

import { NotFoundError } from "../../common/errors/app-error";
import {
  MediaCapturedAtInvalidError,
  MediaIntroInvalidKindError,
  MediaNotOwnedError,
  MediaShotTypeInvalidKindError,
  MediaSlotFullError,
} from "../../common/errors/domain-errors";
import type { R2Service } from "../../infra/media/r2.service";
import type { TalentRepository } from "../talent/talent.repository";
import type { TalentService } from "../talent/talent.service";

import type { MediaRepository } from "./media.repository";
import { MediaService } from "./media.service";

// =============================================================================
// Talent profile phase (B1) — MediaService: the intro video, the relabel
// endpoint and the counted-slot pre-check on presign. The repository owns the
// transactional parts (media.repository.spec.ts).
// =============================================================================

function asset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: "m1",
    talentId: "t1",
    kind: "VIDEO",
    url: "https://media.dev.example.com/talent/t1/video/01.mp4",
    thumbUrl: null,
    durationMs: 20_000,
    sizeBytes: 1024,
    mimeType: "video/mp4",
    isPrimary: false,
    isShowreel: false,
    isIntro: false,
    dialect: null,
    position: 0,
    shotType: null,
    capturedAt: null,
    createdAt: new Date("2026-04-18T00:00:00Z"),
    deletedAt: null,
    ...overrides,
  };
}

function make() {
  const repo = {
    findById: jest.fn(),
    countActiveBySlot: jest.fn().mockResolvedValue(0),
    countActiveGalleryByTalent: jest.fn().mockResolvedValue(0),
    findActiveByUrl: jest.fn().mockResolvedValue(null),
    createAndEnforcePrimary: jest.fn(async (_t: string, data: object) =>
      asset(data as Partial<MediaAsset>),
    ),
    setIntro: jest.fn(),
    clearIntro: jest.fn(),
    relabel: jest.fn(),
  };
  const talent = {
    findByUserId: jest.fn().mockResolvedValue({ id: "t1", userId: "u1" }),
  };
  const r2 = {
    createPresignedPut: jest.fn().mockResolvedValue({
      key: "talent/t1/image/01.jpg",
      uploadUrl: "https://upload.example/put",
      publicUrl: "https://media.dev.example.com/talent/t1/image/01.jpg",
      expiresAt: new Date("2026-04-18T00:10:00Z"),
      headers: {},
    }),
    headObject: jest.fn().mockResolvedValue({
      exists: true,
      contentLength: 1234,
      contentType: null,
    }),
    publicUrlFor: jest.fn(
      (key: string) => `https://media.dev.example.com/${key}`,
    ),
  };
  const talentService = {
    recomputeCompletenessForTalent: jest.fn().mockResolvedValue(undefined),
  };
  const svc = new MediaService(
    repo as unknown as MediaRepository,
    talent as unknown as TalentRepository,
    r2 as unknown as R2Service,
    talentService as unknown as TalentService,
  );
  return { svc, repo, r2, talentService };
}

describe("MediaService.setIntro", () => {
  it("makes a video the intro and answers the asset", async () => {
    const { svc, repo, talentService } = make();
    repo.findById.mockResolvedValue(asset({ isShowreel: true }));
    repo.setIntro.mockResolvedValue(asset({ isIntro: true }));
    const view = await svc.setIntro("u1", "m1");
    expect(repo.setIntro).toHaveBeenCalledWith("t1", "m1");
    expect(view).toMatchObject({ id: "m1", isIntro: true, isShowreel: false });
    // The showreel flag may have come off: completeness follows.
    expect(talentService.recomputeCompletenessForTalent).toHaveBeenCalledWith(
      "t1",
    );
  });

  it("refuses an IMAGE with 400 MEDIA_INTRO_INVALID_KIND", async () => {
    const { svc, repo } = make();
    repo.findById.mockResolvedValue(asset({ kind: "IMAGE" }));
    const err = await svc.setIntro("u1", "m1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MediaIntroInvalidKindError);
    expect(err).toMatchObject({
      code: "MEDIA_INTRO_INVALID_KIND",
      status: 400,
    });
    expect(repo.setIntro).not.toHaveBeenCalled();
  });

  it("404s a missing or deleted asset and 403s another talent's", async () => {
    const { svc, repo } = make();
    repo.findById.mockResolvedValueOnce(null);
    await expect(svc.setIntro("u1", "m1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    repo.findById.mockResolvedValueOnce(asset({ deletedAt: new Date() }));
    await expect(svc.setIntro("u1", "m1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    repo.findById.mockResolvedValueOnce(asset({ talentId: "t2" }));
    await expect(svc.setIntro("u1", "m1")).rejects.toBeInstanceOf(
      MediaNotOwnedError,
    );
    expect(repo.setIntro).not.toHaveBeenCalled();
  });

  it("404s when the asset was deleted under it", async () => {
    const { svc, repo } = make();
    repo.findById.mockResolvedValue(asset());
    repo.setIntro.mockResolvedValue(asset({ deletedAt: new Date() }));
    await expect(svc.setIntro("u1", "m1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("MediaService.clearIntro", () => {
  it("clears the flag and answers the asset (idempotent)", async () => {
    const { svc, repo } = make();
    repo.findById.mockResolvedValue(asset({ isIntro: true }));
    repo.clearIntro.mockResolvedValue(asset({ isIntro: false }));
    await expect(svc.clearIntro("u1", "m1")).resolves.toMatchObject({
      isIntro: false,
    });
    repo.findById.mockResolvedValue(asset({ isIntro: false }));
    await expect(svc.clearIntro("u1", "m1")).resolves.toMatchObject({
      isIntro: false,
    });
    expect(repo.clearIntro).toHaveBeenCalledWith("t1", "m1");
  });

  it("403s another talent's asset", async () => {
    const { svc, repo } = make();
    repo.findById.mockResolvedValue(asset({ talentId: "t2" }));
    await expect(svc.clearIntro("u1", "m1")).rejects.toBeInstanceOf(
      MediaNotOwnedError,
    );
    expect(repo.clearIntro).not.toHaveBeenCalled();
  });
});

describe("MediaService.update (relabel)", () => {
  const photo = asset({ kind: "IMAGE", shotType: "OTHER" });

  it("relabels a photo and recomputes completeness", async () => {
    const { svc, repo, talentService } = make();
    repo.findById.mockResolvedValue(photo);
    repo.relabel.mockResolvedValue({ ...photo, shotType: "HEADSHOT" });
    const view = await svc.update("u1", "m1", {
      shotType: "HEADSHOT",
      capturedAt: "2026-05-01T00:00:00.000Z",
    });
    expect(repo.relabel).toHaveBeenCalledWith("t1", "m1", {
      shotType: "HEADSHOT",
      capturedAt: new Date("2026-05-01T00:00:00.000Z"),
    });
    expect(view.shotType).toBe("HEADSHOT");
    expect(talentService.recomputeCompletenessForTalent).toHaveBeenCalledWith(
      "t1",
    );
  });

  it("passes null to clear and leaves absent keys out", async () => {
    const { svc, repo, talentService } = make();
    repo.findById.mockResolvedValue(photo);
    repo.relabel.mockResolvedValue(photo);
    await svc.update("u1", "m1", { capturedAt: null });
    expect(repo.relabel).toHaveBeenCalledWith("t1", "m1", {
      shotType: undefined,
      capturedAt: null,
    });
    // Only a shot type moves a completeness item.
    expect(talentService.recomputeCompletenessForTalent).not.toHaveBeenCalled();
  });

  it("refuses a VIDEO with 400 MEDIA_SHOT_TYPE_INVALID_KIND", async () => {
    const { svc, repo } = make();
    repo.findById.mockResolvedValue(asset());
    const err = await svc
      .update("u1", "m1", { shotType: "HEADSHOT" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MediaShotTypeInvalidKindError);
    expect(err).toMatchObject({ status: 400 });
    expect(repo.relabel).not.toHaveBeenCalled();
  });

  it("refuses a future capture date", async () => {
    const { svc, repo } = make();
    repo.findById.mockResolvedValue(photo);
    await expect(
      svc.update("u1", "m1", {
        capturedAt: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    ).rejects.toBeInstanceOf(MediaCapturedAtInvalidError);
    expect(repo.relabel).not.toHaveBeenCalled();
  });

  it("lets the repository's MEDIA_SLOT_FULL through", async () => {
    const { svc, repo } = make();
    repo.findById.mockResolvedValue(photo);
    repo.relabel.mockRejectedValue(new MediaSlotFullError("DIGITALS", 4));
    await expect(
      svc.update("u1", "m1", { shotType: "DIGITALS" }),
    ).rejects.toMatchObject({
      code: "MEDIA_SLOT_FULL",
      status: 409,
      params: { shotType: "DIGITALS", max: 4 },
    });
  });

  it("404s / 403s like the other asset routes", async () => {
    const { svc, repo } = make();
    repo.findById.mockResolvedValueOnce(null);
    await expect(svc.update("u1", "m1", {})).rejects.toBeInstanceOf(
      NotFoundError,
    );
    repo.findById.mockResolvedValueOnce({ ...photo, talentId: "t2" });
    await expect(svc.update("u1", "m1", {})).rejects.toBeInstanceOf(
      MediaNotOwnedError,
    );
  });
});

describe("MediaService.register — isIntro (B1)", () => {
  const body = {
    key: "talent/t1/video/01.mp4",
    kind: "VIDEO" as const,
    isPrimary: false,
  };

  it("passes isIntro to the repository for a video", async () => {
    const { svc, repo } = make();
    await svc.register("u1", { ...body, isIntro: true });
    expect(repo.createAndEnforcePrimary).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ isIntro: true }),
      { addToSlot: false },
    );
  });

  it("writes isIntro false otherwise", async () => {
    const { svc, repo } = make();
    await svc.register("u1", body);
    expect(repo.createAndEnforcePrimary).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ isIntro: false }),
      { addToSlot: false },
    );
  });
});

describe("MediaService.createUploadUrl — counted slots (B1)", () => {
  const presign = (
    shotType: "DIGITALS" | "NATURAL" | "OTHER",
    addToSlot?: boolean,
  ) => ({
    kind: "IMAGE" as const,
    contentType: "image/jpeg",
    sizeBytes: 1_000,
    purpose: "ASSET" as const,
    shotType,
    ...(addToSlot !== undefined && { addToSlot }),
  });

  it.each([
    ["DIGITALS", true, 4],
    ["NATURAL", undefined, 6],
    ["NATURAL", false, 6],
  ] as const)(
    "refuses an add to a full %s slot (addToSlot %s, max %i)",
    async (shotType, addToSlot, max) => {
      const { svc, repo, r2 } = make();
      repo.countActiveBySlot.mockResolvedValue(max);
      await expect(
        svc.createUploadUrl("u1", presign(shotType, addToSlot)),
      ).rejects.toMatchObject({
        code: "MEDIA_SLOT_FULL",
        params: { shotType, max },
      });
      expect(r2.createPresignedPut).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, false])(
    "presigns a DIGITALS replace (addToSlot %s) into a full slot",
    async (addToSlot) => {
      const { svc, repo, r2 } = make();
      repo.countActiveBySlot.mockResolvedValue(4);
      await svc.createUploadUrl("u1", presign("DIGITALS", addToSlot));
      expect(r2.createPresignedPut).toHaveBeenCalledTimes(1);
    },
  );

  it("presigns an add while the slot has room, and never counts OTHER", async () => {
    const { svc, repo, r2 } = make();
    repo.countActiveBySlot.mockResolvedValue(3);
    await svc.createUploadUrl("u1", presign("DIGITALS", true));
    await svc.createUploadUrl("u1", presign("OTHER", true));
    expect(repo.countActiveBySlot).toHaveBeenCalledTimes(1);
    expect(r2.createPresignedPut).toHaveBeenCalledTimes(2);
  });

  it("exempts a DIGITALS replace into an occupied slot from the gallery cap", async () => {
    const { svc, repo, r2 } = make();
    repo.countActiveBySlot.mockResolvedValue(1);
    repo.countActiveGalleryByTalent.mockResolvedValue(15);
    await svc.createUploadUrl("u1", presign("DIGITALS"));
    expect(r2.createPresignedPut).toHaveBeenCalledTimes(1);
  });

  it("applies the gallery cap to a DIGITALS add and to a replace into an empty slot", async () => {
    const { svc, repo } = make();
    repo.countActiveGalleryByTalent.mockResolvedValue(15);
    repo.countActiveBySlot.mockResolvedValue(1);
    await expect(
      svc.createUploadUrl("u1", presign("DIGITALS", true)),
    ).rejects.toMatchObject({ code: "MEDIA_LIMIT_REACHED" });
    repo.countActiveBySlot.mockResolvedValue(0);
    await expect(
      svc.createUploadUrl("u1", presign("DIGITALS")),
    ).rejects.toMatchObject({ code: "MEDIA_LIMIT_REACHED" });
  });
});

describe("MediaService.register — addToSlot (B1)", () => {
  const body = (addToSlot?: boolean) => ({
    key: "talent/t1/image/01.jpg",
    kind: "IMAGE" as const,
    isPrimary: false,
    shotType: "DIGITALS" as const,
    ...(addToSlot !== undefined && { addToSlot }),
  });

  it.each([
    [undefined, false],
    [false, false],
    [true, true],
  ])(
    "passes addToSlot %s to the repository as %s",
    async (addToSlot, passed) => {
      const { svc, repo } = make();
      await svc.register("u1", body(addToSlot));
      expect(repo.createAndEnforcePrimary).toHaveBeenCalledWith(
        "t1",
        expect.objectContaining({ shotType: "DIGITALS" }),
        { addToSlot: passed },
      );
    },
  );

  it("lets a DIGITALS replace through at the gallery cap when the slot is occupied", async () => {
    const { svc, repo } = make();
    repo.countActiveBySlot.mockResolvedValue(4);
    repo.countActiveGalleryByTalent.mockResolvedValue(15);
    await svc.register("u1", body());
    expect(repo.createAndEnforcePrimary).toHaveBeenCalled();
    await expect(svc.register("u1", body(true))).rejects.toMatchObject({
      code: "MEDIA_LIMIT_REACHED",
    });
  });
});
