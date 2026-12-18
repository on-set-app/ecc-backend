import { Injectable, Logger } from "@nestjs/common";

import { PrismaService } from "../prisma/prisma.service";
import {
  cacheKeys,
  PRINCIPAL_STATUS_TTL_SECONDS,
  REVOKED_FAMILY_NEGATIVE_TTL_SECONDS,
} from "../cache/cache-keys";
import { CacheService } from "../cache/cache.service";

// =============================================================================
// PrincipalStatusService — "is this account still allowed to act?"
// -----------------------------------------------------------------------------
// Access tokens are stateless, so before Q1.2 a deleted account kept writing
// for the token's lifetime and a suspension only bit on writes after a DB
// lookup. Both guards now read one cached status row per request. Writers
// (self-delete, admin suspend/unsuspend/restore) call `invalidate()`, so the
// change is visible on the very next request on this instance; other
// instances see it within the (short) TTL.
// =============================================================================

export interface PrincipalStatus {
  readonly deletedAt: string | null;
  readonly suspendedAt: string | null;
  readonly suspensionReason: string | null;
  /**
   * Round 4: User.sessionVersion. An access token minted at a lower version
   * (claim `sv`) is refused: its sessions were ended by a reset or the
   * takeover guard. Other instances see a move within the TTL.
   */
  readonly sessionVersion: number;
}

@Injectable()
export class PrincipalStatusService {
  private readonly logger = new Logger(PrincipalStatusService.name);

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
            sessionVersion: true,
          },
        });
        if (!row) return null;
        return {
          deletedAt: row.deletedAt?.toISOString() ?? null,
          suspendedAt: row.suspendedAt?.toISOString() ?? null,
          suspensionReason: row.suspensionReason,
          sessionVersion: row.sessionVersion,
        };
      },
    );
  }

  /**
   * QA 2026-11-02: access tokens are stateless, so logging out (or a
   * detected refresh reuse) left the session's access token working until
   * it expired. The family is recorded in Postgres for the access-token
   * lifetime and the guard refuses tokens carrying it.
   *
   * The guard asks on every request, so answers are cached in process: a
   * revocation for its full lifetime (it cannot be undone), a "not revoked"
   * for a few seconds, which is how long another instance can lag behind.
   */
  async markFamilyRevoked(family: string, ttlSeconds: number): Promise<void> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);
    await this.prisma.revokedTokenFamily.upsert({
      where: { family },
      create: { family, expiresAt },
      update: { expiresAt },
    });
    const key = cacheKeys.revokedFamily(family);
    await this.cache.invalidate(key);
    await this.cache.getOrSet(key, ttlSeconds, async () => true);
    // Housekeeping: expired rows have no further use. Small and indexed.
    await this.prisma.revokedTokenFamily.deleteMany({
      where: { expiresAt: { lte: now } },
    });
  }

  /** Fail-open, as the Redis flag was: an outage degrades to expiry-bound. */
  async isFamilyRevoked(family: string): Promise<boolean> {
    const key = cacheKeys.revokedFamily(family);
    try {
      const revoked = await this.cache.getOrSet(
        key,
        REVOKED_FAMILY_NEGATIVE_TTL_SECONDS,
        async () => this.lookupRevoked(family),
      );
      return revoked === true;
    } catch (err) {
      this.logger.warn(
        `Revoked-family lookup failed for ${family}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  private async lookupRevoked(family: string): Promise<boolean> {
    const row = await this.prisma.revokedTokenFamily.findFirst({
      where: { family, expiresAt: { gt: new Date() } },
      select: { family: true },
    });
    return row !== null;
  }

  invalidate(userId: string): Promise<void> {
    return this.cache.invalidate(cacheKeys.principalStatus(userId));
  }
}
