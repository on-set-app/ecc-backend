import { createHash } from "node:crypto";

import { Injectable } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { ulid } from "ulid";

import type { UserRole } from "@shared";

import { AppConfigService } from "../../../config/config.service";
import {
  AccountLockedError,
  RefreshTokenInvalidError,
  RefreshTokenReusedError,
} from "../../../common/errors/domain-errors";
import { PrincipalStatusService } from "../../../infra/principal/principal-status.service";
import { PrismaService } from "../../../infra/prisma/prisma.service";

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface AccessClaims {
  sub: string;
  role: UserRole;
  typ: "access";
  jti: string;
  // Session family, so revoking the family can stop its access tokens too.
  fam: string;
}

export interface RefreshClaims {
  sub: string;
  role: UserRole;
  typ: "refresh";
  jti: string;
  family: string;
}

export interface RotatedPair extends TokenPair {
  userId: string;
  role: UserRole;
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: AppConfigService,
    private readonly prisma: PrismaService,
    private readonly principals: PrincipalStatusService,
  ) {}

  async issuePair(params: {
    userId: string;
    role: UserRole;
    family?: string;
    userAgent?: string;
    ip?: string;
  }): Promise<TokenPair & { refreshJti: string }> {
    const family = params.family ?? ulid();
    const accessJti = ulid();
    const refreshJti = ulid();
    const { accessTtl, refreshTtl } = this.ttlsFor(params.role);

    const accessToken = await this.jwt.signAsync(
      {
        sub: params.userId,
        role: params.role,
        typ: "access",
        jti: accessJti,
        fam: family,
      } satisfies AccessClaims,
      {
        secret: this.config.auth.accessSecret,
        expiresIn: accessTtl,
      },
    );

    const refreshToken = await this.jwt.signAsync(
      {
        sub: params.userId,
        role: params.role,
        typ: "refresh",
        jti: refreshJti,
        family,
      } satisfies RefreshClaims,
      {
        secret: this.config.auth.refreshSecret,
        expiresIn: refreshTtl,
      },
    );

    const expiresAt = new Date(Date.now() + ttlToSeconds(refreshTtl) * 1000);

    await this.prisma.refreshToken.create({
      data: {
        userId: params.userId,
        jtiHash: this.hashJti(refreshJti),
        family,
        expiresAt,
        userAgent: params.userAgent,
        ip: params.ip,
      },
    });

    return {
      accessToken,
      refreshToken,
      expiresIn: ttlToSeconds(accessTtl),
      refreshJti,
    };
  }

  /**
   * Logout: revoke the presented refresh token's entire family. Silent on
   * invalid/foreign tokens — a logout must never fail or leak whether the
   * token was ever real.
   */
  async revokeByRefreshToken(
    rawRefreshToken: string,
  ): Promise<{ userId: string } | null> {
    let claims: RefreshClaims;
    try {
      claims = await this.jwt.verifyAsync<RefreshClaims>(rawRefreshToken, {
        secret: this.config.auth.refreshSecret,
      });
    } catch {
      return null;
    }
    if (claims.typ !== "refresh") return null;
    await this.revokeFamily(claims.family);
    return { userId: claims.sub };
  }

  private ttlsFor(role: UserRole): { accessTtl: string; refreshTtl: string } {
    if (role === "ADMIN") {
      return {
        accessTtl: this.config.auth.adminAccessTtl,
        refreshTtl: this.config.auth.adminRefreshTtl,
      };
    }
    return {
      accessTtl: this.config.auth.accessTtl,
      refreshTtl: this.config.auth.refreshTtl,
    };
  }

  /**
   * `allowRoles` lets each auth door rotate only its own tokens (the admin
   * back-office and the mobile app share the token format, not the endpoint).
   * A token outside the allowed roles is rejected before anything is consumed.
   */
  async rotate(
    rawRefreshToken: string,
    ctx: { userAgent?: string; ip?: string } = {},
    opts: { allowRoles?: readonly UserRole[] } = {},
  ): Promise<RotatedPair> {
    let claims: RefreshClaims;
    try {
      claims = await this.jwt.verifyAsync<RefreshClaims>(rawRefreshToken, {
        secret: this.config.auth.refreshSecret,
      });
    } catch {
      throw new RefreshTokenInvalidError("Invalid or expired refresh token");
    }

    if (claims.typ !== "refresh") {
      throw new RefreshTokenInvalidError("Token is not a refresh token");
    }
    if (opts.allowRoles && !opts.allowRoles.includes(claims.role)) {
      throw new RefreshTokenInvalidError("Refresh token not accepted here");
    }

    // QA 2026-11-02: a deleted (locked) account's tokens were all revoked by
    // the delete, so rotation used to report REFRESH_TOKEN_REUSED — a
    // security alarm for what is an ordinary locked account. Name the lock,
    // the same code the OTP door returns, so the client can say so.
    const principal = await this.prisma.user.findUnique({
      where: { id: claims.sub },
      select: { deletedAt: true },
    });
    if (!principal) {
      throw new RefreshTokenInvalidError("Refresh token not recognized");
    }
    if (principal.deletedAt) {
      throw new AccountLockedError(
        "Account locked",
        "This account was deleted and is locked. Contact support to restore it.",
      );
    }

    const jtiHash = this.hashJti(claims.jti);

    // Compare-and-swap: atomically revoke the presented token if it is still
    // active. Only one of N racing rotations can transition revokedAt null→now;
    // losers get count === 0 and are treated as reuse.
    const decision = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.refreshToken.findUnique({ where: { jtiHash } });
      if (!existing) return { kind: "invalid" as const };
      if (existing.expiresAt.getTime() <= Date.now())
        return { kind: "invalid" as const };
      if (existing.revokedAt) {
        return { kind: "reused" as const, family: existing.family };
      }

      const revoked = await tx.refreshToken.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (revoked.count === 0) {
        return { kind: "reused" as const, family: existing.family };
      }
      return { kind: "ok" as const, existing };
    });

    if (decision.kind === "invalid") {
      throw new RefreshTokenInvalidError("Refresh token not recognized");
    }
    if (decision.kind === "reused") {
      await this.revokeFamily(decision.family);
      throw new RefreshTokenReusedError(
        "Refresh token reuse detected; family revoked",
      );
    }

    const next = await this.issuePair({
      userId: claims.sub,
      role: claims.role,
      family: claims.family,
      userAgent: ctx.userAgent,
      ip: ctx.ip,
    });

    await this.prisma.refreshToken.update({
      where: { id: decision.existing.id },
      data: { replacedById: this.hashJti(next.refreshJti) },
    });

    return {
      accessToken: next.accessToken,
      refreshToken: next.refreshToken,
      expiresIn: next.expiresIn,
      userId: claims.sub,
      role: claims.role,
    };
  }

  async revokeFamily(family: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { family, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.principals.markFamilyRevoked(family, this.longestAccessTtl());
  }

  // The flag must outlive every access token the family could have minted;
  // the role is not known here, so take the longer of the two TTLs.
  private longestAccessTtl(): number {
    return Math.max(
      ttlToSeconds(this.config.auth.accessTtl),
      ttlToSeconds(this.config.auth.adminAccessTtl),
    );
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /**
   * Round 4: end every session of the user, access tokens included — a
   * password reset, and the pre-account-takeover guard (AUTH-CONTRACT.md).
   * Each family with a live refresh token is revoked as a logout revokes it,
   * so the guard refuses its access tokens at once; then any other live row
   * goes too. The pair the caller issues next starts a new family.
   */
  async revokeAllSessionsForUser(userId: string): Promise<void> {
    const live = await this.prisma.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { family: true },
      distinct: ["family"],
    });
    for (const { family } of live) {
      await this.revokeFamily(family);
    }
    await this.revokeAllForUser(userId);
  }

  private hashJti(jti: string): string {
    return createHash("sha256").update(jti).digest("hex");
  }
}

function ttlToSeconds(ttl: string): number {
  const match = /^(\d+)(s|m|h|d)$/.exec(ttl);
  if (!match) return 900;
  const value = Number(match[1]);
  const unit = match[2];
  switch (unit) {
    case "s":
      return value;
    case "m":
      return value * 60;
    case "h":
      return value * 3600;
    case "d":
      return value * 86400;
    default:
      return 900;
  }
}
