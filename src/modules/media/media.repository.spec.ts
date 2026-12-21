import { Prisma } from "@prisma/client";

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
    update: jest
      .fn()
      .mockImplementation(async ({ data }: { data: unknown }) => data),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    count: jest.fn().mockResolvedValue(0),
    aggregate: jest.fn().mockResolvedValue({ _max: { position: null } }),
    findFirst: jest.fn().mockResolvedValue(null),
    findMany: jest.fn().mockResolvedValue([]),
    findUnique: jest.fn().mockResolvedValue(null),
  };
  // B1: gallery writes lock the talent row first (FOR NO KEY UPDATE).
  const $queryRaw = jest.fn().mockResolvedValue([]);
  // B4: the readiness re-sync reads the talent row (absent here: a no-op).
  const talentProfile = {
    findUnique: jest.fn().mockResolvedValue(null),
    update: jest.fn(),
  };
  const tx = { mediaAsset, $queryRaw, talentProfile };
  const prisma = {
    ...tx,
    $transaction: jest.fn().mockImplementation(async (arg: unknown) => {
      if (typeof arg === "function") return arg(tx);
      return Promise.all(arg as Promise<unknown>[]);
    }),
  };
  return { prisma, mediaAsset, $queryRaw, talentProfile };
}

function makeRepo() {
  const { prisma, mediaAsset, $queryRaw, talentProfile } = makePrisma();
  const repo = new MediaRepository(prisma as unknown as PrismaService);
  return { repo, mediaAsset, $queryRaw, talentProfile, prisma };
}

/** The SQL text of the n-th $queryRaw call (a Prisma.sql template). */
function lockSql(queryRaw: jest.Mock, call = 0): string {
  const sql = queryRaw.mock.calls[call]?.[0] as { strings?: string[] };
  return (sql?.strings ?? []).join("?");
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
  it.each(["HEADSHOT", "FULL_BODY", "PROFILE", "THREE_QUARTER"] as const)(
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

  // B1: DIGITALS is a counted slot now (SHOT_TYPE_LIMITS), like NATURAL.
  it.each(["DIGITALS", "NATURAL"] as const)(
    "never supersedes a %s photo",
    async (shotType) => {
      const { repo, mediaAsset } = makeRepo();
      mediaAsset.count.mockResolvedValue(1);
      await repo.createAndEnforcePrimary("t1", { ...baseCreate, shotType });
      expect(mediaAsset.updateMany).not.toHaveBeenCalled();
      expect(mediaAsset.create).toHaveBeenCalledTimes(1);
    },
  );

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
    const { repo, mediaAsset, $queryRaw } = makeRepo();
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
      data: { isShowreel: true, isIntro: false },
    });
    expect(lockSql($queryRaw)).toContain("FOR NO KEY UPDATE");
  });
});

describe("MediaRepository.remove — showreel self-heal (one transaction, B4)", () => {
  const live = (over: object = {}) => ({
    id: "m1",
    talentId: "t1",
    kind: "VIDEO",
    isShowreel: true,
    deletedAt: null,
    ...over,
  });

  it("soft-deletes and promotes the oldest active VIDEO when no showreel remains", async () => {
    const { repo, mediaAsset, $queryRaw, talentProfile } = makeRepo();
    mediaAsset.findFirst
      .mockResolvedValueOnce(live())
      .mockResolvedValueOnce({ id: "oldest-video" });
    mediaAsset.count.mockResolvedValue(0);
    await repo.remove("t1", "m1");
    expect(lockSql($queryRaw)).toContain("FOR NO KEY UPDATE");
    expect(mediaAsset.update).toHaveBeenCalledWith({
      where: { id: "m1" },
      data: { deletedAt: expect.any(Date) },
    });
    // B1: the intro is never promoted to showreel.
    expect(mediaAsset.findFirst).toHaveBeenLastCalledWith({
      where: { talentId: "t1", kind: "VIDEO", isIntro: false, deletedAt: null },
      orderBy: { createdAt: "asc" },
    });
    expect(mediaAsset.update).toHaveBeenCalledWith({
      where: { id: "oldest-video" },
      data: { isShowreel: true },
    });
    // B4: the ready tabs are re-read in the same transaction.
    expect(talentProfile.findUnique).toHaveBeenCalled();
  });

  it("promotes nothing when an active showreel still exists", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.findFirst.mockResolvedValueOnce(live());
    mediaAsset.count.mockResolvedValue(1);
    await repo.remove("t1", "m1");
    expect(mediaAsset.findFirst).toHaveBeenCalledTimes(1);
    expect(mediaAsset.update).toHaveBeenCalledTimes(1);
  });

  it("promotes nothing when the talent has no remaining videos", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.findFirst
      .mockResolvedValueOnce(live())
      .mockResolvedValueOnce(null);
    mediaAsset.count.mockResolvedValue(0);
    await repo.remove("t1", "m1");
    expect(mediaAsset.update).toHaveBeenCalledTimes(1);
  });

  it("never looks for a showreel when the deleted asset was not one", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.findFirst.mockResolvedValueOnce(
      live({ kind: "IMAGE", isShowreel: false }),
    );
    await repo.remove("t1", "m1");
    expect(mediaAsset.count).not.toHaveBeenCalled();
    expect(mediaAsset.update).toHaveBeenCalledTimes(1);
  });

  it("returns null and writes nothing when the asset is already gone", async () => {
    const { repo, mediaAsset, talentProfile } = makeRepo();
    mediaAsset.findFirst.mockResolvedValueOnce(null);
    await expect(repo.remove("t1", "m1")).resolves.toBeNull();
    expect(mediaAsset.update).not.toHaveBeenCalled();
    expect(talentProfile.findUnique).not.toHaveBeenCalled();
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

// =============================================================================
// Talent profile phase (B1): counted slots, the intro video, relabel.
// =============================================================================

describe("MediaRepository.createAndEnforcePrimary — counted slots (B1)", () => {
  it.each([
    ["DIGITALS", 4],
    ["NATURAL", 6],
  ] as const)(
    "refuses a %s photo past its limit of %i, under the talent lock",
    async (shotType, max) => {
      const { repo, mediaAsset, $queryRaw } = makeRepo();
      mediaAsset.count.mockResolvedValue(max);
      await expect(
        repo.createAndEnforcePrimary("t1", { ...baseCreate, shotType }),
      ).rejects.toMatchObject({
        code: "MEDIA_SLOT_FULL",
        status: 409,
        params: { shotType, max },
      });
      expect(lockSql($queryRaw)).toContain("FOR NO KEY UPDATE");
      expect(mediaAsset.count).toHaveBeenCalledWith({
        where: { talentId: "t1", kind: "IMAGE", shotType, deletedAt: null },
      });
      expect(mediaAsset.create).not.toHaveBeenCalled();
    },
  );

  it("adds the photo while the slot has room", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.count.mockResolvedValue(3);
    await repo.createAndEnforcePrimary("t1", {
      ...baseCreate,
      shotType: "DIGITALS",
    });
    expect(mediaAsset.create).toHaveBeenCalledTimes(1);
  });

  it("does not count OTHER or one-per-slot types", async () => {
    const { repo, mediaAsset } = makeRepo();
    await repo.createAndEnforcePrimary("t1", {
      ...baseCreate,
      shotType: "OTHER",
    });
    expect(mediaAsset.count).not.toHaveBeenCalled();
  });
});

describe("MediaRepository.createAndEnforcePrimary — intro (B1)", () => {
  it("clears the previous intro and never auto-designates the showreel", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.count.mockResolvedValue(0); // no showreel yet
    const created = (await repo.createAndEnforcePrimary("t1", {
      ...baseCreate,
      kind: "VIDEO",
      isIntro: true,
    })) as { isIntro: boolean; isShowreel: boolean };
    expect(created).toMatchObject({ isIntro: true, isShowreel: false });
    expect(mediaAsset.updateMany).toHaveBeenCalledWith({
      where: { talentId: "t1", isIntro: true, deletedAt: null },
      data: { isIntro: false },
    });
    // The showreel count is never consulted for an intro.
    expect(mediaAsset.count).not.toHaveBeenCalled();
  });

  it("never makes an IMAGE the intro", async () => {
    const { repo, mediaAsset } = makeRepo();
    const created = (await repo.createAndEnforcePrimary("t1", {
      ...baseCreate,
      isIntro: true,
    })) as { isIntro: boolean };
    expect(created.isIntro).toBe(false);
    expect(mediaAsset.updateMany).not.toHaveBeenCalled();
  });

  it("writes isIntro false on a plain registration", async () => {
    const { repo } = makeRepo();
    const created = (await repo.createAndEnforcePrimary("t1", {
      ...baseCreate,
      kind: "VIDEO",
    })) as { isIntro: boolean };
    expect(created.isIntro).toBe(false);
  });

  it("runs once more when it loses a unique-index race", async () => {
    const { repo, prisma, mediaAsset } = makeRepo();
    const race = new Prisma.PrismaClientKnownRequestError("unique", {
      code: "P2002",
      clientVersion: "5",
    });
    mediaAsset.create.mockRejectedValueOnce(race);
    await repo.createAndEnforcePrimary("t1", { ...baseCreate, kind: "VIDEO" });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(mediaAsset.create).toHaveBeenCalledTimes(2);
  });

  it("does not retry other errors", async () => {
    const { repo, prisma, mediaAsset } = makeRepo();
    mediaAsset.create.mockRejectedValueOnce(new Error("boom"));
    await expect(
      repo.createAndEnforcePrimary("t1", { ...baseCreate, kind: "VIDEO" }),
    ).rejects.toThrow("boom");
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});

describe("MediaRepository.setIntro / clearIntro (B1)", () => {
  it("clears the other intro, then flags the target and drops its showreel flag", async () => {
    const { repo, mediaAsset, $queryRaw } = makeRepo();
    mediaAsset.findUnique.mockResolvedValue({ id: "m2", isIntro: true });
    const out = await repo.setIntro("t1", "m2");
    expect(lockSql($queryRaw)).toContain("FOR NO KEY UPDATE");
    expect(mediaAsset.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        talentId: "t1",
        isIntro: true,
        deletedAt: null,
        NOT: { id: "m2" },
      },
      data: { isIntro: false },
    });
    expect(mediaAsset.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: "m2", talentId: "t1", deletedAt: null },
      data: { isIntro: true, isShowreel: false },
    });
    expect(out).toEqual({ id: "m2", isIntro: true });
  });

  it("retries once on a unique violation", async () => {
    const { repo, prisma, mediaAsset } = makeRepo();
    mediaAsset.updateMany.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("unique", {
        code: "P2002",
        clientVersion: "5",
      }),
    );
    await repo.setIntro("t1", "m2");
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it("clears only this talent's flag", async () => {
    const { repo, mediaAsset } = makeRepo();
    await repo.clearIntro("t1", "m2");
    expect(mediaAsset.updateMany).toHaveBeenCalledWith({
      where: { id: "m2", talentId: "t1", isIntro: true },
      data: { isIntro: false },
    });
  });
});

describe("MediaRepository.relabel (B1)", () => {
  const photo = {
    id: "m1",
    talentId: "t1",
    kind: "IMAGE",
    shotType: "OTHER",
    deletedAt: null,
  };

  it("returns null for a photo that is not this talent's live asset", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.findFirst.mockResolvedValue(null);
    await expect(
      repo.relabel("t1", "m1", { shotType: "HEADSHOT" }),
    ).resolves.toBeNull();
    expect(mediaAsset.findFirst).toHaveBeenCalledWith({
      where: { id: "m1", talentId: "t1", deletedAt: null },
    });
    expect(mediaAsset.update).not.toHaveBeenCalled();
  });

  it.each([
    ["HEADSHOT", 1],
    ["DIGITALS", 4],
    ["NATURAL", 6],
  ] as const)(
    "refuses a move into a full %s slot (max %i) and deletes nothing",
    async (shotType, max) => {
      const { repo, mediaAsset } = makeRepo();
      mediaAsset.findFirst.mockResolvedValue(photo);
      mediaAsset.count.mockResolvedValue(max);
      await expect(
        repo.relabel("t1", "m1", { shotType }),
      ).rejects.toMatchObject({
        code: "MEDIA_SLOT_FULL",
        params: { shotType, max },
      });
      expect(mediaAsset.count).toHaveBeenCalledWith({
        where: {
          talentId: "t1",
          kind: "IMAGE",
          shotType,
          deletedAt: null,
          NOT: { id: "m1" },
        },
      });
      expect(mediaAsset.update).not.toHaveBeenCalled();
      expect(mediaAsset.updateMany).not.toHaveBeenCalled();
    },
  );

  it("moves a photo into a slot with room", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.findFirst.mockResolvedValue(photo);
    mediaAsset.count.mockResolvedValue(3);
    await repo.relabel("t1", "m1", { shotType: "DIGITALS" });
    expect(mediaAsset.update).toHaveBeenCalledWith({
      where: { id: "m1" },
      data: { shotType: "DIGITALS" },
    });
  });

  it("never counts when the shot type does not change, or for OTHER / null", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.findFirst.mockResolvedValue({ ...photo, shotType: "HEADSHOT" });
    await repo.relabel("t1", "m1", { shotType: "HEADSHOT" });
    mediaAsset.findFirst.mockResolvedValue(photo);
    await repo.relabel("t1", "m1", { shotType: "OTHER" });
    await repo.relabel("t1", "m1", { shotType: null });
    expect(mediaAsset.count).not.toHaveBeenCalled();
    expect(mediaAsset.update).toHaveBeenLastCalledWith({
      where: { id: "m1" },
      data: { shotType: null },
    });
  });

  it("writes only the keys it is given", async () => {
    const { repo, mediaAsset } = makeRepo();
    mediaAsset.findFirst.mockResolvedValue(photo);
    const capturedAt = new Date("2026-05-01T00:00:00Z");
    await repo.relabel("t1", "m1", { capturedAt });
    expect(mediaAsset.update).toHaveBeenCalledWith({
      where: { id: "m1" },
      data: { capturedAt },
    });
  });
});
