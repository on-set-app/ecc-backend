import type { PrismaService } from "../prisma/prisma.service";
import { cacheKeys, PRINCIPAL_STATUS_TTL_SECONDS } from "../redis/cache-keys";
import type { CacheService } from "../redis/cache.service";

import { PrincipalStatusService } from "./principal-status.service";

function makeDeps(
  row: {
    deletedAt: Date | null;
    suspendedAt: Date | null;
    suspensionReason: string | null;
  } | null,
) {
  const prisma = { user: { findUnique: jest.fn().mockResolvedValue(row) } };
  // Cache-aside stand-in: runs the loader and records the key + TTL it was given.
  const cache = {
    getOrSet: jest.fn(
      (_key: string, _ttl: number, loader: () => Promise<unknown>) => loader(),
    ),
    invalidate: jest.fn().mockResolvedValue(undefined),
  };
  const service = new PrincipalStatusService(
    prisma as unknown as PrismaService,
    cache as unknown as CacheService,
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
    });
    await expect(service.getStatus("u1")).resolves.toEqual({
      deletedAt: "2026-09-15T10:00:00.000Z",
      suspendedAt: null,
      suspensionReason: null,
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
});
