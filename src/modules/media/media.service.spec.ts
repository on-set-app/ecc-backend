import type { MediaAsset, TalentProfile } from "@prisma/client";

import { CreateUploadUrlInput, RegisterMediaInput } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import {
  MediaAlreadyRegisteredError,
  MediaCapturedAtInvalidError,
  MediaContentTypeUnsupportedError,
  MediaLimitReachedError,
  MediaNotOwnedError,
  MediaOrderInvalidError,
  MediaPrimaryInvalidKindError,
  MediaShowreelInvalidKindError,
  MediaTooLargeError,
  MediaUploadMismatchError,
  MediaUploadMissingError,
} from "../../common/errors/domain-errors";
import type { R2Service } from "../../infra/media/r2.service";
import type { TalentRepository } from "../talent/talent.repository";
import type { TalentService } from "../talent/talent.service";

import { MediaService } from "./media.service";
import type { MediaRepository } from "./media.repository";

function makeRepo() {
  return {
    listActiveGalleryByTalent: jest.fn(),
    countActiveGalleryByTalent: jest.fn(),
    countActiveBySlot: jest.fn().mockResolvedValue(0),
    findById: jest.fn(),
    findActiveByUrl: jest.fn().mockResolvedValue(null),
    createAndEnforcePrimary: jest.fn(),
    createVoiceSample: jest.fn(),
    reorder: jest.fn().mockResolvedValue(undefined),
    setPrimary: jest.fn().mockResolvedValue(undefined),
    setShowreel: jest.fn().mockResolvedValue(undefined),
    remove: jest.fn(),
  };
}

function makeTalentRepo(
  profile: Partial<TalentProfile> | null = { id: "t1", userId: "u1" },
) {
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
      key: "talent/t1/image/01.jpg",
      uploadUrl: "https://upload.example/put",
      publicUrl: "https://media.dev.example.com/talent/t1/image/01.jpg",
      expiresAt: new Date("2026-04-18T00:10:00Z"),
      headers: { "Content-Type": "image/jpeg" },
    }),
    deleteObject: jest.fn().mockResolvedValue(undefined),
    headObject: jest.fn().mockResolvedValue({
      exists: true,
      contentLength: 1234,
      contentType: null,
    }),
    publicUrlFor: jest.fn(
      (key: string) => `https://media.dev.example.com/${key}`,
    ),
  };
}

function asset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  const now = new Date("2026-04-18T00:00:00Z");
  return {
    id: "m1",
    talentId: "t1",
    kind: "IMAGE",
    url: "https://media.dev.example.com/talent/t1/image/01.jpg",
    thumbUrl: null,
    durationMs: null,
    sizeBytes: 1024,
    mimeType: "image/jpeg",
    isPrimary: true,
    isShowreel: false,
    isIntro: false,
    dialect: null,
    position: 0,
    shotType: null,
    capturedAt: null,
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

describe("MediaService", () => {
  function make(
    profile: Partial<TalentProfile> | null = { id: "t1", userId: "u1" },
  ) {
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

  describe("createUploadUrl", () => {
    it("returns a presigned URL for an image", async () => {
      const { svc, repo, r2 } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(0);

      const res = await svc.createUploadUrl("u1", {
        kind: "IMAGE",
        contentType: "image/jpeg",
        sizeBytes: 2_000_000,
        purpose: "ASSET" as const,
      });

      expect(res.uploadUrl).toBe("https://upload.example/put");
      expect(r2.createPresignedPut).toHaveBeenCalledWith(
        expect.objectContaining({
          contentType: "image/jpeg",
          contentLength: 2_000_000,
          key: expect.stringMatching(
            /^talent\/t1\/image\/[0-9A-HJKMNP-TV-Z]{26}\.jpg$/,
          ),
        }),
      );
    });

    it("rejects disallowed content types", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(0);
      await expect(
        svc.createUploadUrl("u1", {
          kind: "IMAGE",
          contentType: "image/gif",
          sizeBytes: 1_000,
          purpose: "ASSET" as const,
        }),
      ).rejects.toBeInstanceOf(MediaContentTypeUnsupportedError);
    });

    it("rejects oversized uploads", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(0);
      await expect(
        svc.createUploadUrl("u1", {
          kind: "IMAGE",
          contentType: "image/jpeg",
          sizeBytes: 50_000_000,
          purpose: "ASSET" as const,
        }),
      ).rejects.toBeInstanceOf(MediaTooLargeError);
    });

    it("rejects when the asset limit is reached", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(15);
      await expect(
        svc.createUploadUrl("u1", {
          kind: "IMAGE",
          contentType: "image/jpeg",
          sizeBytes: 100,
          purpose: "ASSET" as const,
        }),
      ).rejects.toBeInstanceOf(MediaLimitReachedError);
    });

    it("lets a talent at the cap replace an occupied typed slot", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(15);
      // The HEADSHOT slot already holds a photo, so this upload supersedes
      // rather than adds — the active count is unchanged and the cap must
      // not refuse it. Otherwise refreshing a headshot is a dead end until
      // the talent deletes an unrelated portfolio photo.
      repo.countActiveBySlot.mockResolvedValue(1);
      await expect(
        svc.createUploadUrl("u1", {
          kind: "IMAGE",
          contentType: "image/jpeg",
          sizeBytes: 100,
          purpose: "ASSET" as const,
          shotType: "HEADSHOT" as const,
        }),
      ).resolves.toBeDefined();
    });

    it("still refuses a NEW typed slot at the cap", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(15);
      repo.countActiveBySlot.mockResolvedValue(0);
      await expect(
        svc.createUploadUrl("u1", {
          kind: "IMAGE",
          contentType: "image/jpeg",
          sizeBytes: 100,
          purpose: "ASSET" as const,
          shotType: "DIGITALS" as const,
        }),
      ).rejects.toBeInstanceOf(MediaLimitReachedError);
    });

    it("still refuses an untyped portfolio upload at the cap", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(15);
      repo.countActiveBySlot.mockResolvedValue(1);
      await expect(
        svc.createUploadUrl("u1", {
          kind: "IMAGE",
          contentType: "image/jpeg",
          sizeBytes: 100,
          purpose: "ASSET" as const,
          shotType: "OTHER" as const,
        }),
      ).rejects.toBeInstanceOf(MediaLimitReachedError);
    });

    it("throws NotFound when the user has no talent profile", async () => {
      const { svc } = make(null);
      await expect(
        svc.createUploadUrl("u1", {
          kind: "IMAGE",
          contentType: "image/jpeg",
          sizeBytes: 100,
          purpose: "ASSET" as const,
        }),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    // UX phase B3b: the voice sample.
    it.each([
      ["audio/mp4", "m4a"],
      ["audio/x-m4a", "m4a"],
      ["audio/mpeg", "mp3"],
      ["audio/aac", "aac"],
    ])(
      "presigns a voice sample (%s) under audio/ as .%s, outside the gallery cap",
      async (contentType, ext) => {
        const { svc, repo, r2 } = make();
        repo.countActiveGalleryByTalent.mockResolvedValue(15); // full gallery
        await svc.createUploadUrl(
          "u1",
          CreateUploadUrlInput.parse({
            kind: "AUDIO",
            contentType,
            sizeBytes: 100_000,
          }),
        );
        expect(repo.countActiveGalleryByTalent).not.toHaveBeenCalled();
        expect(r2.createPresignedPut).toHaveBeenCalledWith({
          key: expect.stringMatching(
            new RegExp(`^talent/t1/audio/[0-9A-HJKMNP-TV-Z]{26}\\.${ext}$`),
          ),
          contentType,
          contentLength: 100_000,
        });
      },
    );

    it("refuses a voice sample that is not audio, or over 10 MB", async () => {
      const { svc, r2 } = make();
      await expect(
        svc.createUploadUrl("u1", {
          kind: "AUDIO",
          contentType: "video/mp4",
          sizeBytes: 100_000,
          purpose: "ASSET" as const,
        }),
      ).rejects.toBeInstanceOf(MediaContentTypeUnsupportedError);
      await expect(
        svc.createUploadUrl("u1", {
          kind: "AUDIO",
          contentType: "audio/mp4",
          sizeBytes: 10 * 1024 * 1024 + 1,
          purpose: "ASSET" as const,
        }),
      ).rejects.toBeInstanceOf(MediaTooLargeError);
      expect(r2.createPresignedPut).not.toHaveBeenCalled();
    });

    it("refuses audio content types for the remaining kinds", async () => {
      const { svc } = make();
      await expect(
        svc.createUploadUrl("u1", {
          kind: "VIDEO",
          contentType: "audio/mpeg",
          sizeBytes: 100_000,
          purpose: "ASSET" as const,
        }),
      ).rejects.toBeInstanceOf(MediaContentTypeUnsupportedError);
    });

    it("THUMBNAIL presign skips the gallery cap and keys under thumb/", async () => {
      const { svc, repo, r2 } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(15); // full gallery
      await svc.createUploadUrl("u1", {
        kind: "IMAGE",
        contentType: "image/jpeg",
        sizeBytes: 200_000,
        purpose: "THUMBNAIL" as const,
      });
      expect(repo.countActiveGalleryByTalent).not.toHaveBeenCalled();
      expect(r2.createPresignedPut).toHaveBeenCalledWith(
        expect.objectContaining({
          key: expect.stringMatching(
            /^talent\/t1\/thumb\/[0-9A-HJKMNP-TV-Z]{26}\.jpg$/,
          ),
        }),
      );
    });

    it("refuses the removed TAPE purpose at the DTO (self-tape removed)", () => {
      // No new tape object may reach storage once the purge has run.
      const parsed = CreateUploadUrlInput.safeParse({
        kind: "VIDEO",
        contentType: "video/mp4",
        sizeBytes: 5000,
        purpose: "TAPE",
      });
      expect(parsed.success).toBe(false);
    });

    it("rejects THUMBNAIL presigns above the 1MB thumb cap", async () => {
      const { svc } = make();
      await expect(
        svc.createUploadUrl("u1", {
          kind: "IMAGE",
          contentType: "image/jpeg",
          sizeBytes: 2_000_000,
          purpose: "THUMBNAIL" as const,
        }),
      ).rejects.toBeInstanceOf(MediaTooLargeError);
    });
  });

  describe("register", () => {
    it("registers a new asset and returns a public view", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(1);
      repo.createAndEnforcePrimary.mockResolvedValue(
        asset({ isPrimary: false }),
      );

      const view = await svc.register("u1", {
        key: "talent/t1/image/xyz.jpg",
        kind: "IMAGE",
        isPrimary: false,
      });

      expect(view.id).toBe("m1");
      expect(repo.createAndEnforcePrimary).toHaveBeenCalledWith(
        "t1",
        expect.objectContaining({
          kind: "IMAGE",
          url: expect.stringContaining("talent/t1/image/xyz.jpg"),
        }),
        { addToSlot: false },
      );
    });

    it("refuses a key presigned for another kind (Q1.6, QA F-06)", async () => {
      const { svc, repo } = make();
      await expect(
        svc.register("u1", {
          key: "talent/t1/image/xyz.jpg",
          kind: "VIDEO",
          isPrimary: false,
          durationMs: 1000,
        }),
      ).rejects.toBeInstanceOf(MediaUploadMismatchError);
      expect(repo.createAndEnforcePrimary).not.toHaveBeenCalled();
    });

    it("refuses a key whose object was never uploaded (Q1.6, QA F-07)", async () => {
      const { svc, repo, r2 } = make();
      r2.headObject.mockResolvedValue({
        exists: false,
        contentLength: null,
        contentType: null,
      });
      await expect(
        svc.register("u1", {
          key: "talent/t1/image/xyz.jpg",
          kind: "IMAGE",
          isPrimary: false,
        }),
      ).rejects.toBeInstanceOf(MediaUploadMissingError);
      expect(repo.createAndEnforcePrimary).not.toHaveBeenCalled();
    });

    it("refuses a stored content type that does not match the kind", async () => {
      const { svc, r2 } = make();
      r2.headObject.mockResolvedValue({
        exists: true,
        contentLength: 10,
        contentType: "image/jpeg",
      });
      await expect(
        svc.register("u1", {
          key: "talent/t1/video/xyz.mp4",
          kind: "VIDEO",
          isPrimary: false,
        }),
      ).rejects.toBeInstanceOf(MediaContentTypeUnsupportedError);
    });

    it("refuses registering the same object twice (Q1.6, QA F-05)", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(0);
      repo.findActiveByUrl.mockResolvedValue(asset());
      await expect(
        svc.register("u1", {
          key: "talent/t1/image/xyz.jpg",
          kind: "IMAGE",
          isPrimary: false,
        }),
      ).rejects.toBeInstanceOf(MediaAlreadyRegisteredError);
      expect(repo.createAndEnforcePrimary).not.toHaveBeenCalled();
    });

    it("persists shotType + capturedAt for wizard photo slots (Phase 3)", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(0);
      repo.createAndEnforcePrimary.mockResolvedValue(
        asset({
          shotType: "HEADSHOT",
          capturedAt: new Date("2026-03-01T00:00:00Z"),
        }),
      );

      const view = await svc.register("u1", {
        key: "talent/t1/image/head.jpg",
        kind: "IMAGE",
        isPrimary: true,
        shotType: "HEADSHOT",
        capturedAt: "2026-03-01T00:00:00.000Z",
      });

      expect(repo.createAndEnforcePrimary).toHaveBeenCalledWith(
        "t1",
        expect.objectContaining({
          shotType: "HEADSHOT",
          capturedAt: new Date("2026-03-01T00:00:00.000Z"),
        }),
        { addToSlot: false },
      );
      expect(view.shotType).toBe("HEADSHOT");
      expect(view.capturedAt).toBe("2026-03-01T00:00:00.000Z");
    });

    it("rejects a capturedAt in the future", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(0);

      const nextYear = new Date(
        Date.now() + 365 * 24 * 3600 * 1000,
      ).toISOString();
      await expect(
        svc.register("u1", {
          key: "talent/t1/image/head.jpg",
          kind: "IMAGE",
          isPrimary: false,
          capturedAt: nextYear,
        }),
      ).rejects.toBeInstanceOf(MediaCapturedAtInvalidError);
      expect(repo.createAndEnforcePrimary).not.toHaveBeenCalled();
    });

    it("rejects keys that do not belong to the caller", async () => {
      const { svc } = make();
      await expect(
        svc.register("u1", {
          key: "talent/OTHER/image/xyz.jpg",
          kind: "IMAGE",
          isPrimary: false,
        }),
      ).rejects.toBeInstanceOf(MediaUploadMismatchError);
    });

    // UX phase B3b: the cover and logo keys' flat-name rule.
    it.each([
      "talent/t1/image/../../t2/image/x.jpg",
      "talent/t1/image/sub/x.jpg",
      "talent/t1/image/.hidden",
      "talent/t1/image/",
    ])("rejects the key %j", async (key) => {
      const { svc, r2, repo } = make();
      await expect(
        svc.register("u1", { key, kind: "IMAGE", isPrimary: false }),
      ).rejects.toBeInstanceOf(MediaUploadMismatchError);
      expect(r2.headObject).not.toHaveBeenCalled();
      expect(repo.createAndEnforcePrimary).not.toHaveBeenCalled();
    });

    it("rejects a thumbKey that is not one flat name under thumb/", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(1);
      await expect(
        svc.register("u1", {
          key: "talent/t1/video/xyz.mp4",
          kind: "VIDEO",
          isPrimary: false,
          thumbKey: "talent/t1/thumb/../image/xyz.jpg",
        }),
      ).rejects.toBeInstanceOf(MediaUploadMismatchError);
      expect(repo.createAndEnforcePrimary).not.toHaveBeenCalled();
    });

    it("leaves out a poster that was never uploaded, keeping the asset", async () => {
      const { svc, repo, r2 } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(1);
      r2.headObject.mockImplementation(async (key: string) => ({
        exists: !key.includes("/thumb/"),
        contentLength: 1234,
        contentType: null,
      }));
      repo.createAndEnforcePrimary.mockResolvedValue(
        asset({ kind: "VIDEO", isPrimary: false }),
      );
      await svc.register("u1", {
        key: "talent/t1/video/xyz.mp4",
        kind: "VIDEO",
        isPrimary: false,
        durationMs: 30_000,
        thumbKey: "talent/t1/thumb/xyz.jpg",
      });
      expect(r2.headObject).toHaveBeenCalledWith("talent/t1/thumb/xyz.jpg");
      expect(repo.createAndEnforcePrimary).toHaveBeenCalledWith(
        "t1",
        expect.objectContaining({ thumbUrl: null }),
        { addToSlot: false },
      );
    });

    it("persists thumbUrl when a valid thumbKey is provided for VIDEO", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(1);
      repo.createAndEnforcePrimary.mockResolvedValue(
        asset({ kind: "VIDEO", isPrimary: false }),
      );
      await svc.register("u1", {
        key: "talent/t1/video/xyz.mp4",
        kind: "VIDEO",
        isPrimary: false,
        durationMs: 30_000,
        thumbKey: "talent/t1/thumb/xyz.jpg",
      });
      expect(repo.createAndEnforcePrimary).toHaveBeenCalledWith(
        "t1",
        expect.objectContaining({
          thumbUrl: "https://media.dev.example.com/talent/t1/thumb/xyz.jpg",
        }),
        { addToSlot: false },
      );
    });

    it("rejects thumbKeys outside the caller thumb/ prefix", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(1);
      await expect(
        svc.register("u1", {
          key: "talent/t1/video/xyz.mp4",
          kind: "VIDEO",
          isPrimary: false,
          thumbKey: "talent/OTHER/thumb/xyz.jpg",
        }),
      ).rejects.toBeInstanceOf(MediaUploadMismatchError);
    });

    // UX phase B3b: the voice sample.
    it("registers a voice sample past a full gallery and drops the replaced objects", async () => {
      const { svc, repo, r2 } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(15); // full gallery
      r2.headObject.mockResolvedValue({
        exists: true,
        contentLength: 5_000,
        contentType: "audio/mp4",
      });
      const url = "https://media.dev.example.com/talent/t1/audio/v.m4a";
      repo.createVoiceSample.mockResolvedValue({
        asset: asset({
          kind: "AUDIO",
          url,
          isPrimary: false,
          durationMs: 30_000,
          mimeType: "audio/mp4",
        }),
        supersededUrls: [
          "https://media.dev.example.com/talent/t1/audio/old.m4a",
          // A racing register of the same key: never dropped.
          url,
        ],
      });
      r2.deleteObject.mockRejectedValueOnce(new Error("R2 down"));
      const view = await svc.register(
        "u1",
        RegisterMediaInput.parse({
          key: "talent/t1/audio/v.m4a",
          kind: "AUDIO",
          durationMs: 30_000,
        }),
      );
      expect(repo.countActiveGalleryByTalent).not.toHaveBeenCalled();
      expect(repo.createAndEnforcePrimary).not.toHaveBeenCalled();
      expect(repo.createVoiceSample).toHaveBeenCalledWith("t1", {
        kind: "AUDIO",
        url,
        durationMs: 30_000,
        mimeType: "audio/mp4",
        sizeBytes: 5_000,
      });
      // Best-effort: a failed delete does not fail the register.
      expect(r2.deleteObject.mock.calls).toEqual([["talent/t1/audio/old.m4a"]]);
      expect(view).toMatchObject({ kind: "AUDIO", isPrimary: false });
    });

    it("refuses a voice sample whose stored object is not audio", async () => {
      const { svc, repo, r2 } = make();
      r2.headObject.mockResolvedValue({
        exists: true,
        contentLength: 5_000,
        contentType: "image/jpeg",
      });
      await expect(
        svc.register("u1", {
          key: "talent/t1/audio/v.m4a",
          kind: "AUDIO",
          isPrimary: false,
        }),
      ).rejects.toBeInstanceOf(MediaContentTypeUnsupportedError);
      expect(repo.createAndEnforcePrimary).not.toHaveBeenCalled();
    });

    it("refuses AUDIO on a key presigned for another kind, and the reverse", async () => {
      const { svc, repo } = make();
      await expect(
        svc.register("u1", {
          key: "talent/t1/image/v.jpg",
          kind: "AUDIO",
          isPrimary: false,
        }),
      ).rejects.toBeInstanceOf(MediaUploadMismatchError);
      await expect(
        svc.register("u1", {
          key: "talent/t1/audio/v.m4a",
          kind: "VIDEO",
          isPrimary: false,
        }),
      ).rejects.toBeInstanceOf(MediaUploadMismatchError);
      expect(repo.createAndEnforcePrimary).not.toHaveBeenCalled();
    });

    it("never writes a dialect, even when an old client sends one", async () => {
      const { svc, repo } = make();
      repo.countActiveGalleryByTalent.mockResolvedValue(1);
      repo.createAndEnforcePrimary.mockResolvedValue(asset({ kind: "IMAGE" }));
      const input = RegisterMediaInput.parse({
        key: "talent/t1/image/xyz.jpg",
        kind: "IMAGE",
        dialect: "EGYPTIAN",
      });
      const view = await svc.register("u1", input);
      expect(input).not.toHaveProperty("dialect");
      expect(repo.createAndEnforcePrimary).toHaveBeenCalledWith(
        "t1",
        expect.not.objectContaining({ dialect: expect.anything() }),
        { addToSlot: false },
      );
      expect(view).not.toHaveProperty("dialect");
    });
  });

  describe("reorder", () => {
    const gallery = [
      asset({ id: "a", position: 0 }),
      asset({ id: "b", position: 1, isPrimary: false }),
      asset({ id: "c", position: 2, isPrimary: false }),
    ];

    it("rewrites positions for a complete id set and returns the new order", async () => {
      const { svc, repo } = make();
      repo.listActiveGalleryByTalent
        .mockResolvedValueOnce(gallery)
        .mockResolvedValueOnce([gallery[2], gallery[0], gallery[1]]);
      const result = await svc.reorder("u1", { ids: ["c", "a", "b"] });
      expect(repo.reorder).toHaveBeenCalledWith("t1", ["c", "a", "b"]);
      expect(result.map((m) => m.id)).toEqual(["c", "a", "b"]);
    });

    it.each([
      [["a", "b"], "missing an id"],
      [["a", "b", "c", "zzz"], "foreign id"],
      [["a", "a", "b"], "duplicate id"],
    ])("rejects %j (%s)", async (ids) => {
      const { svc, repo } = make();
      repo.listActiveGalleryByTalent.mockResolvedValue(gallery);
      await expect(
        svc.reorder("u1", { ids: ids as string[] }),
      ).rejects.toBeInstanceOf(MediaOrderInvalidError);
      expect(repo.reorder).not.toHaveBeenCalled();
    });
  });

  describe("setPrimary", () => {
    it("promotes an owned IMAGE and recomputes completeness", async () => {
      const { svc, repo, talentService } = make();
      repo.findById.mockResolvedValue(asset({ isPrimary: false }));
      await svc.setPrimary("u1", "m1");
      expect(repo.setPrimary).toHaveBeenCalledWith("t1", "m1");
      expect(talentService.recomputeCompletenessForTalent).toHaveBeenCalledWith(
        "t1",
      );
    });

    it("rejects VIDEO assets as cover", async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(
        asset({ kind: "VIDEO", isPrimary: false }),
      );
      await expect(svc.setPrimary("u1", "m1")).rejects.toBeInstanceOf(
        MediaPrimaryInvalidKindError,
      );
    });

    it("rejects another talent's asset", async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(asset({ talentId: "other" }));
      await expect(svc.setPrimary("u1", "m1")).rejects.toBeInstanceOf(
        MediaNotOwnedError,
      );
    });
  });

  describe("setShowreel", () => {
    it("promotes an owned VIDEO and recomputes completeness", async () => {
      const { svc, repo, talentService } = make();
      repo.findById.mockResolvedValue(
        asset({ kind: "VIDEO", isPrimary: false }),
      );
      await svc.setShowreel("u1", "m1");
      expect(repo.setShowreel).toHaveBeenCalledWith("t1", "m1");
      expect(talentService.recomputeCompletenessForTalent).toHaveBeenCalledWith(
        "t1",
      );
    });

    it("rejects non-VIDEO assets", async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(
        asset({ kind: "IMAGE", isPrimary: false }),
      );
      await expect(svc.setShowreel("u1", "m1")).rejects.toBeInstanceOf(
        MediaShowreelInvalidKindError,
      );
      expect(repo.setShowreel).not.toHaveBeenCalled();
    });

    it("rejects another talent's asset", async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(
        asset({ kind: "VIDEO", talentId: "other" }),
      );
      await expect(svc.setShowreel("u1", "m1")).rejects.toBeInstanceOf(
        MediaNotOwnedError,
      );
    });

    it("404s on missing or soft-deleted assets", async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(
        asset({ kind: "VIDEO", deletedAt: new Date() }),
      );
      await expect(svc.setShowreel("u1", "m1")).rejects.toBeInstanceOf(
        NotFoundError,
      );
    });
  });

  describe("remove", () => {
    it("soft-deletes an owned asset", async () => {
      const { svc, repo, r2, talentService } = make();
      repo.findById.mockResolvedValue(asset());
      repo.remove.mockResolvedValue(asset({ deletedAt: new Date() }));
      await svc.remove("u1", "m1");
      // The repository deletes and self-heals the showreel in one locked
      // transaction (B1).
      expect(repo.remove).toHaveBeenCalledWith("t1", "m1");
      expect(r2.deleteObject).toHaveBeenCalledWith("talent/t1/image/01.jpg");
      expect(talentService.recomputeCompletenessForTalent).toHaveBeenCalledWith(
        "t1",
      );
    });

    it("succeeds quietly and cleans up nothing when a concurrent delete won (B1)", async () => {
      const { svc, repo, r2, talentService } = make();
      repo.findById.mockResolvedValue(asset());
      repo.remove.mockResolvedValue(null);
      await expect(svc.remove("u1", "m1")).resolves.toBeUndefined();
      expect(r2.deleteObject).not.toHaveBeenCalled();
      expect(
        talentService.recomputeCompletenessForTalent,
      ).not.toHaveBeenCalled();
    });

    it("rejects deletion of another talent's asset", async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(asset({ talentId: "other" }));
      await expect(svc.remove("u1", "m1")).rejects.toBeInstanceOf(
        MediaNotOwnedError,
      );
    });

    it("throws NotFound when already soft-deleted", async () => {
      const { svc, repo } = make();
      repo.findById.mockResolvedValue(asset({ deletedAt: new Date() }));
      await expect(svc.remove("u1", "m1")).rejects.toBeInstanceOf(
        NotFoundError,
      );
      expect(repo.remove).not.toHaveBeenCalled();
    });

    it("also deletes the poster thumbnail object when present", async () => {
      const { svc, repo, r2 } = make();
      repo.findById.mockResolvedValue(
        asset({
          kind: "VIDEO",
          url: "https://media.dev.example.com/talent/t1/video/01.mp4",
          thumbUrl: "https://media.dev.example.com/talent/t1/thumb/01.jpg",
        }),
      );
      repo.remove.mockResolvedValue(asset({ deletedAt: new Date() }));
      await svc.remove("u1", "m1");
      expect(r2.deleteObject).toHaveBeenCalledWith("talent/t1/video/01.mp4");
      expect(r2.deleteObject).toHaveBeenCalledWith("talent/t1/thumb/01.jpg");
    });
  });
});
