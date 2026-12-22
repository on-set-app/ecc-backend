import { createHash } from "node:crypto";

import { Injectable } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import type { Prisma } from "@prisma/client";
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
import { TYPE_PENDING_SQL } from "../session-user";

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/** UX phase B1: a pair, with the account-type state it was minted at. */
export interface IssuedPair extends TokenPair {
  /** The account had no type yet (session-user.ts); the access token says so. */
  typePending: boolean;
}

export interface AccessClaims {
  sub: string;
  role: UserRole;
  typ: "access";
  jti: string;
  // Session family, so revoking the family can stop its access tokens too.
  fam: string;
  // The user's sessionVersion when minted (round 4); absent reads as 0.
  sv: number;
  // UX phase B1: present (true) only while the account has no type yet; the
  // guards refuse such a token on every route that needs a type. Absent on
  // a typed account's token and on tokens minted before it existed.
  tp?: true;
}

export interface RefreshClaims {
  sub: string;
  role: UserRole;
  typ: "refresh";
  jti: string;
  family: string;
  // The user's sessionVersion when minted (round 4); absent reads as 0.
  sv?: number;
}

export interface RotatedPair extends IssuedPair {
  userId: string;
  role: UserRole;
}

/**
 * issuePair was asked for a pair at a session version the account has moved
 * past: its sessions were ended after the caller checked the credentials.
 * Each door answers it as its own refusal (login: INVALID_CREDENTIALS).
 */
export class SessionVersionChangedError extends Error {
  constructor() {
    super(
      "The account's sessions were ended after the credentials were checked",
    );
    this.name = "SessionVersionChangedError";
  }
}

type Tx = Prisma.TransactionClient;

/**
 * The user's session version, holding the row FOR SHARE until the caller's
 * transaction ends: a write that moves the version (a reset, the takeover
 * guard) waits for a pair being issued to commit — and then revokes it —
 * or commits first, and the pair is refused. null when there is no user.
 * UX phase B1: with the role and whether the account has no type yet, read
 * in the same statement, so a pair can never say "typed" for a typeless
 * account, and a rotation mints the role the account has now.
 */
async function lockSessionVersion(
  tx: Tx,
  userId: string,
): Promise<{
  sessionVersion: number;
  role: UserRole;
  typePending: boolean;
} | null> {
  const rows = await tx.$queryRaw<
    Array<{ sessionVersion: number; role: UserRole; typePending: boolean }>
  >`
    SELECT u."sessionVersion", u."role"::text AS "role",
           ${TYPE_PENDING_SQL} AS "typePending"
    FROM "User" u WHERE u."id" = ${userId} FOR SHARE OF u`;
  return rows[0] ?? null;
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: AppConfigService,
    private readonly prisma: PrismaService,
    private readonly principals: PrincipalStatusService,
  ) {}

  /**
   * A new access + refresh pair, stamped with the user's current session
   * version, read under a row lock in the same transaction as the refresh
   * row's insert (`tx`: the caller's, else its own). With `sessionVersion`
   * the caller states the version its proof was checked at (a password
   * login); if the account has moved past it, SessionVersionChangedError and
   * nothing is issued.
   */
  async issuePair(
    params: {
      userId: string;
      role: UserRole;
      family?: string;
      userAgent?: string;
      ip?: string;
      sessionVersion?: number;
    },
    tx?: Tx,
  ): Promise<IssuedPair & { refreshJti: string }> {
    if (!tx) {
      return this.prisma.$transaction((own) => this.issuePair(params, own));
    }
    const state = await lockSessionVersion(tx, params.userId);
    if (state === null) {
      throw new RefreshTokenInvalidError("No such account");
    }
    const { sessionVersion: version, typePending } = state;
    if (
      params.sessionVersion !== undefined &&
      params.sessionVersion !== version
    ) {
      throw new SessionVersionChangedError();
    }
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
        sv: version,
        ...(typePending ? { tp: true as const } : {}),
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
        sv: version,
      } satisfies RefreshClaims,
      {
        secret: this.config.auth.refreshSecret,
        expiresIn: refreshTtl,
      },
    );

    const expiresAt = new Date(Date.now() + ttlToSeconds(refreshTtl) * 1000);

    await tx.refreshToken.create({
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
      typePending,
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

    // One transaction, under the user's row lock (lockSessionVersion):
    // compare-and-swap the presented token (only one of N racing rotations
    // can move revokedAt null→now; losers get count === 0 and are treated as
    // reuse), check its session version, and store the next pair. A reset or
    // the takeover guard that moves the version therefore lands entirely
    // before this rotation (the token is refused) or entirely after it (the
    // new pair is stale and revoked with the rest): a rotation in flight
    // cannot outlive it (AUTH-CONTRACT.md §3.10).
    const decision = await this.prisma.$transaction(async (tx) => {
      const state = await lockSessionVersion(tx, claims.sub);
      const existing = await tx.refreshToken.findUnique({ where: { jtiHash } });
      if (!existing || !state) {
        return { kind: "invalid" as const };
      }
      // UX phase B1 security review: the role is the account's as locked
      // now, not the one written into the refresh token, so a refresh
      // racing a role change cannot keep minting the old role.
      const { sessionVersion: version, role } = state;
      if (opts.allowRoles && !opts.allowRoles.includes(role)) {
        return { kind: "invalid" as const };
      }
      if (existing.expiresAt.getTime() <= Date.now())
        return { kind: "invalid" as const };
      if (existing.revokedAt) {
        return { kind: "reused" as const, family: existing.family };
      }
      if ((claims.sv ?? 0) !== version) {
        return { kind: "ended" as const, family: existing.family };
      }

      const revoked = await tx.refreshToken.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (revoked.count === 0) {
        return { kind: "reused" as const, family: existing.family };
      }

      const next = await this.issuePair(
        {
          userId: claims.sub,
          role,
          family: claims.family,
          userAgent: ctx.userAgent,
          ip: ctx.ip,
          sessionVersion: version,
        },
        tx,
      );
      await tx.refreshToken.update({
        where: { id: existing.id },
        data: { replacedById: this.hashJti(next.refreshJti) },
      });
      return { kind: "ok" as const, next, role };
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
    if (decision.kind === "ended") {
      // Minted before the account's sessions were ended: not reuse, just over.
      await this.revokeFamily(decision.family);
      throw new RefreshTokenInvalidError("Session ended; sign in again");
    }
    const { next, role } = decision;

    return {
      accessToken: next.accessToken,
      refreshToken: next.refreshToken,
      expiresIn: next.expiresIn,
      typePending: next.typePending,
      userId: claims.sub,
      role,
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
   * goes too. The pair the caller issues next starts a new family. Called
   * after the caller's transaction moved User.sessionVersion, which is what
   * stops a pair issued concurrently with this sweep (it carries the old
   * version); the sweep ends the sessions it can see at once.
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
    // The caller moved the session version: this instance's access guard
    // sees it on the next request (others within the status cache's TTL).
    await this.principals.invalidate(userId);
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
