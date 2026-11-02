import { Injectable } from "@nestjs/common";

import { PrismaService } from "../prisma/prisma.service";
import { cacheKeys, PRINCIPAL_STATUS_TTL_SECONDS } from "../redis/cache-keys";
import { CacheService } from "../redis/cache.service";

// =============================================================================
// PrincipalStatusService — "is this account still allowed to act?"
// -----------------------------------------------------------------------------
// Access tokens are stateless, so before Q1.2 a deleted account kept writing
// for the token's lifetime and a suspension only bit on writes after a DB
// lookup. Both guards now read one cached status row per request. Writers
// (self-delete, admin suspend/unsuspend/restore) call `invalidate()`, so the
// change is visible on the very next request; the TTL is only a backstop.
// =============================================================================

export interface PrincipalStatus {
  readonly deletedAt: string | null;
  readonly suspendedAt: string | null;
  readonly suspensionReason: string | null;
}

@Injectable()
export class PrincipalStatusService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
  ) {}

  /** `null` means no such user. */
  getStatus(userId: string): Promise<PrincipalStatus | null> {
    return this.cache.getOrSet(
      cacheKeys.principalStatus(userId),
      PRINCIPAL_STATUS_TTL_SECONDS,
      async () => {
        const row = await this.prisma.user.findUnique({
          where: { id: userId },
          select: {
            deletedAt: true,
            suspendedAt: true,
            suspensionReason: true,
          },
        });
        if (!row) return null;
        return {
          deletedAt: row.deletedAt?.toISOString() ?? null,
          suspendedAt: row.suspendedAt?.toISOString() ?? null,
          suspensionReason: row.suspensionReason,
        };
      },
    );
  }

  /**
   * QA 2026-11-02: access tokens are stateless, so logging out (or a
   * detected refresh reuse) left the session's access token working until
   * it expired. The family is flagged for the access-token lifetime and the
   * guard refuses tokens carrying it. Fail-open, like every cache read: a
   * Redis outage degrades to the old expiry-bound behaviour.
   */
  markFamilyRevoked(family: string, ttlSeconds: number): Promise<void> {
    return this.cache.setFlag(cacheKeys.revokedFamily(family), ttlSeconds);
  }

  isFamilyRevoked(family: string): Promise<boolean> {
    return this.cache.hasFlag(cacheKeys.revokedFamily(family));
  }

  invalidate(userId: string): Promise<void> {
    return this.cache.invalidate(cacheKeys.principalStatus(userId));
  }
}
