import type { PrismaService } from "../../infra/prisma/prisma.service";

import { MediaRepository } from "./media.repository";

// =============================================================================
// MediaRepository spec — Phase 4 transactional invariants that live below
// the service layer: typed-slot supersede, showreel auto-designation on the
// first VIDEO, atomic showreel reassignment, and delete self-healing.
// The Prisma transaction is mocked: `$transaction(fn)` runs the callback
// against the same delegate mock so `where`/`data` payloads are assertable.
// =============================================================================

function makePrisma() {
  const mediaAsset = {
    create: jest
      .fn()
      .mockImplementation(async ({ data }: { data: unknown }) => data),
    update: jest.fn().mockResolvedValue(undefined),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    count: jest.fn().mockResolvedValue(0),
    aggregate: jest.fn().mockResolvedValue({ _max: { position: null } }),
    findFirst: jest.fn().mockResolvedValue(null),
    findMany: jest.fn().mockResolvedValue([]),
  };
  const prisma = {
    mediaAsset,
    $transaction: jest.fn().mockImplementation(async (arg: unknown) => {
      if (typeof arg === "function") return arg({ mediaAsset });
      return Promise.all(arg as Promise<unknown>[]);
    }),
  };
  return { prisma, mediaAsset };
}

function makeRepo() {
  const { prisma, mediaAsset } = makePrisma();
  const repo = new MediaRepository(prisma as unknown as PrismaService);
  return { repo, mediaAsset };
}

const baseCreate = {
  kind: "IMAGE",
  url: "https://media/x.jpg",
  thumbUrl: null,
  isPrimary: false,
  durationMs: null,
  sizeBytes: null,
  mimeType: null,
  dialect: null,
  shotType: null,
  capturedAt: null,
} as const;

describe("MediaRepository.createAndEnforcePrimary — typed-slot supersede", () => {
  it.each([
    "HEADSHOT",
    "FULL_BODY",
    "PROFILE",
    "THREE_QUARTER",
    "DIGITALS",
  ] as const)(
    "soft-deletes the previous active %s before creating the new one",
    async (shotType) => {
      const { repo, mediaAsset } = makeRepo();
      await repo.createAndEnforcePrimary("t1", { ...baseCreate, shotType });
      expect(mediaAsset.updateMany).toHaveBeenCalledWith({
        where: { talentId: "t1", kind: "IMAGE", shotType, deletedAt: null },
        data: { deletedAt: expect.any(Date) },
      });
    },
  );

  it("does not supersede OTHER or untyped images", async () => {
    const { repo, mediaAsset } = makeRepo();
    await repo.createAndEnforcePrimary("t1", {
      ...baseCreate,
      shotType: "OTHER",
    });
    await repo.createAndEnforcePrimary("t1", { ...baseCreate });
    // No soft-delete updateMany fired (isPrimary is false, kind is IMAGE).
    expect(mediaAsset.updateMany).not.toHaveBeenCalled();
  });

  it("does not run the slot supersede for VIDEO assets", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.count.mockResolvedValue(1); // showreel already exists
    await repo.createAndEnforcePrimary("t1", { ...baseCreate, kind: "VIDEO" });
    expect(mediaAsset.updateMany).not.toHaveBeenCalled();
  });
});

describe("MediaRepository.createAndEnforcePrimary — showreel auto-designation", () => {
  it("marks the first active VIDEO as the showreel", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.count.mockResolvedValue(0); // no active showreel yet
    const created = await repo.createAndEnforcePrimary("t1", {
      ...baseCreate,
      kind: "VIDEO",
    });
    expect((created as { isShowreel: boolean }).isShowreel).toBe(true);
  });

  it("leaves later videos unflagged when a showreel already exists", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.count.mockResolvedValue(1);
    const created = await repo.createAndEnforcePrimary("t1", {
      ...baseCreate,
      kind: "VIDEO",
    });
    expect((created as { isShowreel: boolean }).isShowreel).toBe(false);
  });

  it("never auto-flags IMAGE assets", async () => {
    const { repo, mediaAsset } = makeRepo();
    const created = await repo.createAndEnforcePrimary("t1", { ...baseCreate });
    expect((created as { isShowreel: boolean }).isShowreel).toBe(false);
    expect(mediaAsset.count).not.toHaveBeenCalled();
  });
});

describe("MediaRepository.setShowreel", () => {
  it("demotes other showreels and promotes the target atomically", async () => {
    const { repo, mediaAsset } = makeRepo();
    await repo.setShowreel("t1", "m2");
    expect(mediaAsset.updateMany).toHaveBeenCalledWith({
      where: {
        talentId: "t1",
        isShowreel: true,
        deletedAt: null,
        NOT: { id: "m2" },
      },
      data: { isShowreel: false },
    });
    expect(mediaAsset.updateMany).toHaveBeenCalledWith({
      where: { id: "m2", talentId: "t1", deletedAt: null },
      data: { isShowreel: true },
    });
  });
});

describe("MediaRepository.promoteOldestVideoToShowreel", () => {
  it("promotes the oldest active VIDEO when no showreel remains", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.count.mockResolvedValue(0);
    mediaAsset.findFirst.mockResolvedValue({ id: "oldest-video" });
    await repo.promoteOldestVideoToShowreel("t1");
    expect(mediaAsset.findFirst).toHaveBeenCalledWith({
      where: { talentId: "t1", kind: "VIDEO", deletedAt: null },
      orderBy: { createdAt: "asc" },
    });
    expect(mediaAsset.update).toHaveBeenCalledWith({
      where: { id: "oldest-video" },
      data: { isShowreel: true },
    });
  });

  it("is a no-op when an active showreel still exists", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.count.mockResolvedValue(1);
    await repo.promoteOldestVideoToShowreel("t1");
    expect(mediaAsset.findFirst).not.toHaveBeenCalled();
    expect(mediaAsset.update).not.toHaveBeenCalled();
  });

  it("is a no-op when the talent has no remaining videos", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.count.mockResolvedValue(0);
    mediaAsset.findFirst.mockResolvedValue(null);
    await repo.promoteOldestVideoToShowreel("t1");
    expect(mediaAsset.update).not.toHaveBeenCalled();
  });
});

describe("MediaRepository.createAndEnforcePrimary — cover photo across a slot replace", () => {
  it("carries isPrimary to the replacement when the superseded slot held the cover", async () => {
    const { repo, mediaAsset } = makeRepo();
    // The outgoing HEADSHOT was the profile's cover photo.
    mediaAsset.findMany.mockResolvedValue([{ isPrimary: true }]);

    const created = (await repo.createAndEnforcePrimary("t1", {
      kind: "IMAGE",
      url: "https://media/new-headshot.jpg",
      shotType: "HEADSHOT",
      isPrimary: false,
    } as never)) as { isPrimary: boolean };

    // Without this the talent's cover silently became null everywhere:
    // primaryPhotoUrl on the public profile AND their tile in producer search.
    expect(created.isPrimary).toBe(true);
  });

  it("leaves isPrimary false when the superseded slot was not the cover", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.findMany.mockResolvedValue([{ isPrimary: false }]);

    const created = (await repo.createAndEnforcePrimary("t1", {
      kind: "IMAGE",
      url: "https://media/new-headshot.jpg",
      shotType: "HEADSHOT",
      isPrimary: false,
    } as never)) as { isPrimary: boolean };

    expect(created.isPrimary).toBe(false);
  });
});
