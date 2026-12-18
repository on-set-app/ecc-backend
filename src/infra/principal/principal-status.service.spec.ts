import type { PrismaService } from "../prisma/prisma.service";
import { cacheKeys, PRINCIPAL_STATUS_TTL_SECONDS } from "../cache/cache-keys";
import { CacheService } from "../cache/cache.service";

import { PrincipalStatusService } from "./principal-status.service";

function makeDeps(
  row: {
    deletedAt: Date | null;
    suspendedAt: Date | null;
    suspensionReason: string | null;
    sessionVersion?: number;
  } | null,
) {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue(row) },
    revokedTokenFamily: {
      upsert: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  // The real in-process cache, spied on so tests can see keys and TTLs.
  const cache = new CacheService();
  jest.spyOn(cache, "getOrSet");
  jest.spyOn(cache, "invalidate");
  const service = new PrincipalStatusService(
    prisma as unknown as PrismaService,
    cache,
  );
  return { prisma, cache, service };
}

describe("PrincipalStatusService", () => {
  it("reads the status through the cache under the principal key with the short TTL", async () => {
    const { cache, service } = makeDeps({
      deletedAt: null,
      suspendedAt: null,
      suspensionReason: null,
    });
    await service.getStatus("u1");
    expect(cache.getOrSet).toHaveBeenCalledWith(
      cacheKeys.principalStatus("u1"),
      PRINCIPAL_STATUS_TTL_SECONDS,
      expect.any(Function),
    );
  });

  it("serialises dates as ISO strings so the cached JSON round-trips", async () => {
    const { service } = makeDeps({
      deletedAt: new Date("2026-09-15T10:00:00Z"),
      suspendedAt: null,
      suspensionReason: null,
      sessionVersion: 2,
    });
    await expect(service.getStatus("u1")).resolves.toEqual({
      deletedAt: "2026-09-15T10:00:00.000Z",
      suspendedAt: null,
      suspensionReason: null,
      sessionVersion: 2,
    });
  });

  it("returns null for an unknown user", async () => {
    const { service } = makeDeps(null);
    await expect(service.getStatus("ghost")).resolves.toBeNull();
  });

  it("invalidate drops exactly the principal key", async () => {
    const { cache, service } = makeDeps(null);
    await service.invalidate("u1");
    expect(cache.invalidate).toHaveBeenCalledWith(
      cacheKeys.principalStatus("u1"),
    );
  });

  describe("revoked session families (Postgres, no Redis)", () => {
    it("records the revocation with its expiry", async () => {
      const { prisma, service } = makeDeps(null);
      const before = Date.now();
      await service.markFamilyRevoked("fam1", 900);
      const call = prisma.revokedTokenFamily.upsert.mock.calls[0][0];
      expect(call.where).toEqual({ family: "fam1" });
      const expiresAt = (call.create.expiresAt as Date).getTime();
      expect(expiresAt).toBeGreaterThanOrEqual(before + 900_000);
      expect(call.update.expiresAt).toEqual(call.create.expiresAt);
    });

    it("answers revoked from the table while the row is live", async () => {
      const { prisma, service } = makeDeps(null);
      prisma.revokedTokenFamily.findFirst.mockResolvedValue({ family: "f" });
      await expect(service.isFamilyRevoked("f")).resolves.toBe(true);
      const where = prisma.revokedTokenFamily.findFirst.mock.calls[0][0].where;
      expect(where.family).toBe("f");
      expect(where.expiresAt.gt).toBeInstanceOf(Date);
    });

    it("answers not revoked when no live row exists", async () => {
      const { service } = makeDeps(null);
      await expect(service.isFamilyRevoked("f")).resolves.toBe(false);
    });

    it("sees its own revocation at once, without a read", async () => {
      const { prisma, service } = makeDeps(null);
      await service.markFamilyRevoked("fam1", 900);
      await expect(service.isFamilyRevoked("fam1")).resolves.toBe(true);
      expect(prisma.revokedTokenFamily.findFirst).not.toHaveBeenCalled();
    });

    it("fails open on a database error, like the Redis flag did", async () => {
      const { prisma, service } = makeDeps(null);
      prisma.revokedTokenFamily.findFirst.mockRejectedValue(new Error("down"));
      await expect(service.isFamilyRevoked("f")).resolves.toBe(false);
    });
  });
});
