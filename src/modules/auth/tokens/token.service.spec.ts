import { JwtService } from "@nestjs/jwt";

import type { AppConfig } from "../../../config/env.schema";
import { AppConfigService } from "../../../config/config.service";
import {
  AccountLockedError,
  RefreshTokenInvalidError,
  RefreshTokenReusedError,
} from "../../../common/errors/domain-errors";
import type { PrincipalStatusService } from "../../../infra/principal/principal-status.service";
import type { PrismaService } from "../../../infra/prisma/prisma.service";

import { TokenService } from "./token.service";

type RefreshRow = {
  id: string;
  userId: string;
  jtiHash: string;
  family: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
  userAgent: string | null;
  ip: string | null;
};

function makePrismaShim() {
  const rows = new Map<string, RefreshRow>();
  let nextId = 1;

  const refreshToken = {
    create: jest.fn(async ({ data }: { data: Partial<RefreshRow> }) => {
      const row: RefreshRow = {
        id: String(nextId++),
        userId: data.userId as string,
        jtiHash: data.jtiHash as string,
        family: data.family as string,
        expiresAt: data.expiresAt as Date,
        revokedAt: null,
        replacedById: null,
        userAgent: data.userAgent ?? null,
        ip: data.ip ?? null,
      };
      rows.set(row.id, row);
      return row;
    }),
    findUnique: jest.fn(async ({ where }: { where: { jtiHash: string } }) => {
      for (const row of rows.values()) {
        if (row.jtiHash === where.jtiHash) return row;
      }
      return null;
    }),
    update: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<RefreshRow>;
      }) => {
        const row = rows.get(where.id);
        if (!row) throw new Error("not found");
        const next = { ...row, ...data };
        rows.set(where.id, next);
        return next;
      },
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { id?: string; family?: string; revokedAt?: null };
        data: Partial<RefreshRow>;
      }) => {
        let count = 0;
        for (const row of rows.values()) {
          const matchesId = where.id === undefined || row.id === where.id;
          const matchesFamily =
            where.family === undefined || row.family === where.family;
          const matchesRevoked =
            where.revokedAt === undefined || row.revokedAt === where.revokedAt;
          if (matchesId && matchesFamily && matchesRevoked) {
            rows.set(row.id, { ...row, ...data });
            count++;
          }
        }
        return { count };
      },
    ),
  };

  const deletedUsers = new Set<string>();
  const user = {
    findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      deletedAt: deletedUsers.has(where.id) ? new Date() : null,
    })),
  };

  const api = {
    refreshToken,
    user,
    $transaction: jest.fn(
      <T>(fn: (tx: { refreshToken: typeof refreshToken }) => Promise<T>) =>
        fn({ refreshToken }),
    ),
  };
  return { api, rows, deletedUsers };
}

function makeConfig(): AppConfigService {
  const cfg: AppConfig = {
    env: "test",
    port: 3000,
    logLevel: "info",
    corsOrigins: [],
    sentryDsn: undefined,
    db: { url: "postgresql://test" },
    redis: { url: "redis://test" },
    auth: {
      accessSecret: "a".repeat(32),
      refreshSecret: "r".repeat(32),
      accessTtl: "15m",
      refreshTtl: "30d",
      adminAccessTtl: "10m",
      adminRefreshTtl: "12h",
    },
    email: {
      provider: "log",
      resendApiKey: undefined,
      from: "ON-SET <no-reply@on-set.app>",
    },
    media: {
      accountId: "a",
      accessKeyId: "b",
      secretAccessKey: "c",
      bucket: "d",
      publicBaseUrl: "https://cdn.test",
    },
    otp: {
      ttlSeconds: 300,
      maxPerHour: 5,
      maxPerIpPerHour: 30,
      resendCooldownSeconds: 30,
      signupHoldSeconds: 900,
      signupHoldMaxSeconds: 1800,
      hmacSecret: "o".repeat(32),
      devFixedCode: undefined,
    },
    emailStatus: { maxPerHour: 10, maxPerIpPerHour: 30 },
    plans: { producerProMonthlyEgp: null },
    support: { contactEmail: "support@test.local" },
    rateLimits: { searchPerHour: 120 },
  };
  return AppConfigService.fromValues(cfg);
}

describe("TokenService", () => {
  function makeService() {
    const config = makeConfig();
    const jwt = new JwtService({});
    const { api, rows, deletedUsers } = makePrismaShim();
    const principals = {
      markFamilyRevoked: jest.fn().mockResolvedValue(undefined),
    };
    const service = new TokenService(
      jwt,
      config,
      api as unknown as PrismaService,
      principals as unknown as PrincipalStatusService,
    );
    return { service, api, rows, jwt, config, deletedUsers, principals };
  }

  it("issues an access/refresh pair and persists the refresh jti", async () => {
    const { service, rows } = makeService();
    const pair = await service.issuePair({ userId: "u1", role: "TALENT" });

    expect(pair.accessToken).toBeTruthy();
    expect(pair.refreshToken).toBeTruthy();
    expect(pair.expiresIn).toBe(900);
    expect(rows.size).toBe(1);
    const [row] = [...rows.values()];
    expect(row.userId).toBe("u1");
    expect(row.revokedAt).toBeNull();
  });

  it("rotates the pair, revokes the previous refresh, and keeps the family", async () => {
    const { service, rows } = makeService();
    const first = await service.issuePair({ userId: "u1", role: "TALENT" });

    const rotated = await service.rotate(first.refreshToken);

    expect(rotated.userId).toBe("u1");
    expect(rotated.role).toBe("TALENT");
    expect(rows.size).toBe(2);
    const families = new Set([...rows.values()].map((r) => r.family));
    expect(families.size).toBe(1);
    const revoked = [...rows.values()].filter((r) => r.revokedAt !== null);
    expect(revoked).toHaveLength(1);
  });

  it("rejects reuse of an already-rotated refresh token and revokes the family", async () => {
    const { service, rows } = makeService();
    const first = await service.issuePair({ userId: "u1", role: "TALENT" });
    await service.rotate(first.refreshToken);

    await expect(service.rotate(first.refreshToken)).rejects.toBeInstanceOf(
      RefreshTokenReusedError,
    );

    const active = [...rows.values()].filter((r) => r.revokedAt === null);
    expect(active).toHaveLength(0);
  });

  it("answers ACCOUNT_LOCKED for a deleted account instead of REFRESH_TOKEN_REUSED", async () => {
    const { service, rows, deletedUsers } = makeService();
    const first = await service.issuePair({ userId: "u1", role: "TALENT" });
    // Self-delete revokes every refresh token and stamps deletedAt.
    for (const row of rows.values()) row.revokedAt = new Date();
    deletedUsers.add("u1");

    await expect(service.rotate(first.refreshToken)).rejects.toBeInstanceOf(
      AccountLockedError,
    );
  });

  it("carries the session family on the access token", async () => {
    const { service, jwt } = makeService();
    const pair = await service.issuePair({ userId: "u1", role: "TALENT" });
    const claims = jwt.decode(pair.accessToken) as { fam?: string };
    const refresh = jwt.decode(pair.refreshToken) as { family: string };
    expect(claims.fam).toBe(refresh.family);
  });

  it("logout marks the family revoked for the access-token lifetime", async () => {
    const { service, jwt, principals } = makeService();
    const pair = await service.issuePair({ userId: "u1", role: "TALENT" });
    await service.revokeByRefreshToken(pair.refreshToken);
    const { family } = jwt.decode(pair.refreshToken) as { family: string };
    // 15m default access TTL.
    expect(principals.markFamilyRevoked).toHaveBeenCalledWith(family, 900);
  });

  it("rejects an unknown refresh token", async () => {
    const { service, jwt, config } = makeService();
    const orphan = await jwt.signAsync(
      { sub: "u2", role: "TALENT", typ: "refresh", jti: "ghost", family: "g" },
      { secret: config.auth.refreshSecret, expiresIn: "1h" },
    );

    await expect(service.rotate(orphan)).rejects.toBeInstanceOf(
      RefreshTokenInvalidError,
    );
  });

  it("rejects a tampered / invalid-signature refresh token", async () => {
    const { service } = makeService();
    await expect(service.rotate("not.a.jwt")).rejects.toBeInstanceOf(
      RefreshTokenInvalidError,
    );
  });

  describe("admin sessions", () => {
    it("issues ADMIN pairs with the shorter admin TTLs", async () => {
      const { service, rows } = makeService();
      const before = Date.now();

      const pair = await service.issuePair({ userId: "adm", role: "ADMIN" });

      expect(pair.expiresIn).toBe(600);
      const [row] = [...rows.values()];
      const twelveHours = 12 * 3600 * 1000;
      expect(row.expiresAt.getTime() - before).toBeGreaterThanOrEqual(
        twelveHours - 1000,
      );
      expect(row.expiresAt.getTime() - before).toBeLessThanOrEqual(
        twelveHours + 1000,
      );
    });

    it("keeps the default TTLs for non-admin roles", async () => {
      const { service, rows } = makeService();
      const before = Date.now();

      const pair = await service.issuePair({ userId: "u1", role: "PRODUCER" });

      expect(pair.expiresIn).toBe(900);
      const [row] = [...rows.values()];
      const thirtyDays = 30 * 86400 * 1000;
      expect(row.expiresAt.getTime() - before).toBeGreaterThanOrEqual(
        thirtyDays - 1000,
      );
    });

    it("admin rotation keeps the shorter TTLs (role is carried in the refresh claims)", async () => {
      const { service } = makeService();
      const first = await service.issuePair({ userId: "adm", role: "ADMIN" });

      const rotated = await service.rotate(first.refreshToken);

      expect(rotated.expiresIn).toBe(600);
    });

    it("rotate refuses a token whose role is outside allowRoles without consuming it", async () => {
      const { service, rows } = makeService();
      const first = await service.issuePair({ userId: "adm", role: "ADMIN" });

      await expect(
        service.rotate(
          first.refreshToken,
          {},
          { allowRoles: ["TALENT", "PRODUCER"] },
        ),
      ).rejects.toBeInstanceOf(RefreshTokenInvalidError);

      const [row] = [...rows.values()];
      expect(row.revokedAt).toBeNull();
    });

    it("rotate accepts a token whose role is inside allowRoles", async () => {
      const { service } = makeService();
      const first = await service.issuePair({ userId: "adm", role: "ADMIN" });

      const rotated = await service.rotate(
        first.refreshToken,
        {},
        { allowRoles: ["ADMIN"] },
      );

      expect(rotated.role).toBe("ADMIN");
    });
  });

  describe("revokeByRefreshToken (logout)", () => {
    it("revokes the whole family so neither the presented nor a sibling token can rotate", async () => {
      const { service, rows } = makeService();
      const first = await service.issuePair({ userId: "u1", role: "TALENT" });
      const second = await service.rotate(first.refreshToken);

      const result = await service.revokeByRefreshToken(second.refreshToken);

      expect(result).toEqual({ userId: "u1" });
      const active = [...rows.values()].filter((r) => r.revokedAt === null);
      expect(active).toHaveLength(0);
      await expect(service.rotate(second.refreshToken)).rejects.toBeInstanceOf(
        RefreshTokenReusedError,
      );
    });

    it("is a silent no-op for an invalid or foreign token", async () => {
      const { service } = makeService();

      await expect(
        service.revokeByRefreshToken("not.a.jwt"),
      ).resolves.toBeNull();
    });

    it("does not touch other families of the same user", async () => {
      const { service, rows } = makeService();
      const phone = await service.issuePair({ userId: "u1", role: "TALENT" });
      await service.issuePair({ userId: "u1", role: "TALENT" });

      await service.revokeByRefreshToken(phone.refreshToken);

      const active = [...rows.values()].filter((r) => r.revokedAt === null);
      expect(active).toHaveLength(1);
    });
  });
});
