import { Injectable } from "@nestjs/common";
import { Prisma, type User } from "@prisma/client";

import type {
  AdminLoginInput,
  AdminMeView,
  RefreshInput,
  TokenPair,
} from "@shared";
import { AdminEmail } from "@shared";

import { hashPassword, verifyPassword } from "../../../common/crypto/password";
import {
  AdminInvalidCredentialsError,
  AdminLoginLockedError,
  RefreshTokenInvalidError,
} from "../../../common/errors/domain-errors";
import {
  AuditService,
  type AuditRequestContext,
} from "../../../infra/audit/audit.service";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { TokenService } from "../../auth/tokens/token.service";

const ADMIN_ROLES = ["ADMIN"] as const;

// A real hash we compare against when the email is unknown, so a missing
// account costs the same time as a wrong password.
const DUMMY_HASH_PROMISE = hashPassword("onset-admin-dummy-password");

// Per-email lockout — complements the per-IP @Throttle on the route so a
// distributed guesser against one admin email still hits a wall.
function utc(date: Date): Prisma.Sql {
  return Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

const LOCKOUT_MAX_FAILURES = 10;
// Must stay within AUTH_RATE_LIMIT_LONGEST_WINDOW_SECONDS (auth-rate-limit.ts):
// the hourly sweep deletes AuthRateLimit rows past that window plus a grace.
export const LOCKOUT_WINDOW_SECONDS = 15 * 60;
const LOCKOUT_KEY_PREFIX = "admin:login:fail:";

type LoginFailureReason =
  | "locked"
  | "unknown_email"
  | "not_admin"
  | "deleted"
  | "no_password"
  | "bad_password";

/**
 * The back-office's only door. Everything here is admin-specific by design:
 * mobile and admin share the token *format*, never an endpoint.
 */
@Injectable()
export class AdminAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {}

  async login(
    input: AdminLoginInput,
    ctx: AuditRequestContext,
  ): Promise<TokenPair> {
    const email = AdminEmail.parse(input.email);

    if (await this.isLocked(email)) {
      await this.auditLoginFailure(null, email, "locked", ctx);
      // Q1.10 (QA A-03): after the threshold the operator must be told they
      // are locked out, or a correct password looks like a wrong one for
      // 15 minutes. Per-email, post-threshold only: no enumeration.
      const retryAfterSeconds = await this.lockSecondsLeft(email);
      throw new AdminLoginLockedError(
        "Too many attempts",
        `Too many failed sign-in attempts. Try again in ${Math.max(1, Math.ceil(retryAfterSeconds / 60))} minutes.`,
        { retryAfterSeconds },
      );
    }

    const user = await this.prisma.user.findUnique({ where: { email } });

    const failure = await this.checkCredentials(user, input.password);
    if (failure) {
      await this.recordFailure(email);
      await this.auditLoginFailure(user, email, failure, ctx);
      throw new AdminInvalidCredentialsError("Invalid email or password");
    }
    const admin = user as User;

    const pair = await this.tokens.issuePair({
      userId: admin.id,
      role: admin.role,
      userAgent: ctx.userAgent,
      ip: ctx.ip,
    });
    await this.clearFailures(email);
    await this.audit.log(
      admin.id,
      "admin.login",
      "user",
      admin.id,
      undefined,
      ctx,
    );

    return toTokenPair(pair, admin);
  }

  async refresh(
    input: RefreshInput,
    ctx: AuditRequestContext,
  ): Promise<TokenPair> {
    const rotated = await this.tokens.rotate(input.refreshToken, ctx, {
      allowRoles: ADMIN_ROLES,
    });
    const user = await this.prisma.user.findUnique({
      where: { id: rotated.userId },
    });
    if (!user || user.role !== "ADMIN" || user.deletedAt) {
      throw new RefreshTokenInvalidError("Refresh token not accepted here");
    }
    return toTokenPair(rotated, user);
  }

  async logout(input: RefreshInput, ctx: AuditRequestContext): Promise<void> {
    const revoked = await this.tokens.revokeByRefreshToken(input.refreshToken);
    if (!revoked) return;
    await this.audit.log(
      revoked.userId,
      "admin.logout",
      "user",
      revoked.userId,
      undefined,
      ctx,
    );
  }

  async me(userId: string): Promise<AdminMeView> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.role !== "ADMIN" || user.deletedAt || !user.email) {
      throw new RefreshTokenInvalidError("Admin account not available");
    }
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: "ADMIN",
      locale: user.locale,
    };
  }

  private async checkCredentials(
    user: User | null,
    password: string,
  ): Promise<LoginFailureReason | null> {
    const storedHash = user?.passwordHash ?? (await DUMMY_HASH_PROMISE);
    const matches = await verifyPassword(password, storedHash);
    if (!user) return "unknown_email";
    if (user.role !== "ADMIN") return "not_admin";
    if (user.deletedAt) return "deleted";
    if (!user.passwordHash) return "no_password";
    if (!matches) return "bad_password";
    return null;
  }

  // Failed-login counters live in AuthRateLimit (Postgres): production has no
  // Redis. One fixed window per address; a new window starts after it lapses.
  private async lockSecondsLeft(email: string): Promise<number> {
    const row = await this.readFailures(email);
    if (!row) return LOCKOUT_WINDOW_SECONDS;
    const left = Math.ceil(
      (row.windowStart.getTime() + LOCKOUT_WINDOW_SECONDS * 1000 - Date.now()) /
        1000,
    );
    return left > 0 ? left : LOCKOUT_WINDOW_SECONDS;
  }

  private async isLocked(email: string): Promise<boolean> {
    const row = await this.readFailures(email);
    return (row?.count ?? 0) >= LOCKOUT_MAX_FAILURES;
  }

  /** The live window's counter, or null when there is none or it lapsed. */
  private async readFailures(
    email: string,
  ): Promise<{ count: number; windowStart: Date } | null> {
    const row = await this.prisma.authRateLimit.findUnique({
      where: { key: LOCKOUT_KEY_PREFIX + email },
      select: { count: true, windowStart: true },
    });
    if (!row) return null;
    const lapsed =
      row.windowStart.getTime() + LOCKOUT_WINDOW_SECONDS * 1000 <= Date.now();
    return lapsed ? null : row;
  }

  private async recordFailure(email: string): Promise<void> {
    const now = new Date();
    const cutoff = new Date(now.getTime() - LOCKOUT_WINDOW_SECONDS * 1000);
    // One statement, so parallel failures cannot all read the same count.
    await this.prisma.$executeRaw`
      INSERT INTO "AuthRateLimit" ("key", "count", "windowStart")
      VALUES (${LOCKOUT_KEY_PREFIX + email}, 1, ${utc(now)})
      ON CONFLICT ("key") DO UPDATE
      SET "count" = CASE WHEN "AuthRateLimit"."windowStart" <= ${utc(cutoff)}
                         THEN 1 ELSE "AuthRateLimit"."count" + 1 END,
          "windowStart" = CASE WHEN "AuthRateLimit"."windowStart" <= ${utc(cutoff)}
                               THEN ${utc(now)} ELSE "AuthRateLimit"."windowStart" END`;
  }

  private async clearFailures(email: string): Promise<void> {
    await this.prisma.authRateLimit.deleteMany({
      where: { key: LOCKOUT_KEY_PREFIX + email },
    });
  }

  private auditLoginFailure(
    user: User | null,
    email: string,
    reason: LoginFailureReason,
    ctx: AuditRequestContext,
  ): Promise<void> {
    if (user) {
      return this.audit.log(
        user.id,
        "admin.login_failed",
        "user",
        user.id,
        { reason },
        ctx,
      );
    }
    return this.audit.log(
      null,
      "admin.login_failed",
      "admin_auth",
      email,
      { reason },
      ctx,
    );
  }
}

function toTokenPair(
  pair: { accessToken: string; refreshToken: string; expiresIn: number },
  user: User,
): TokenPair {
  return {
    accessToken: pair.accessToken,
    refreshToken: pair.refreshToken,
    expiresIn: pair.expiresIn,
    user: {
      id: user.id,
      role: user.role,
      roleConfirmed: user.roleConfirmedAt !== null,
      locale: user.locale,
      fullName: user.fullName,
      email: user.email,
    },
  };
}
