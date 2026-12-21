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

import { SessionVersionChangedError, TokenService } from "./token.service";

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
  // Open transactions, and for each refresh row whether it was written in one.
  let depth = 0;
  const writtenInTx = new Map<string, boolean>();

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
      writtenInTx.set(row.id, depth > 0);
      return row;
    }),
    findMany: jest.fn(async ({ where }: { where: { userId: string } }) => {
      const families = new Set<string>();
      for (const row of rows.values()) {
        if (row.userId === where.userId && row.revokedAt === null) {
          families.add(row.family);
        }
      }
      return [...families].map((family) => ({ family }));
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

  // User.sessionVersion (0 unless a test moves it), read FOR SHARE with
  // the role and whether the account has no type yet (UX phase B1; typed
  // unless listed; "adm" is the admin, everyone else TALENT unless set).
  const versions = new Map<string, number>();
  const typeless = new Set<string>();
  const roles = new Map<string, string>([["adm", "ADMIN"]]);
  const $queryRaw = jest.fn(
    async (_sql: TemplateStringsArray, ...values: unknown[]) => {
      const userId = values.find((v): v is string => typeof v === "string")!;
      return [
        {
          sessionVersion: versions.get(userId) ?? 0,
          role: roles.get(userId) ?? "TALENT",
          typePending: typeless.has(userId),
        },
      ];
    },
  );
  const tx = { refreshToken, $queryRaw };

  const api = {
    refreshToken,
    user,
    $queryRaw,
    $transaction: jest.fn(async <T>(fn: (t: typeof tx) => Promise<T>) => {
      depth += 1;
      try {
        return await fn(tx);
      } finally {
        depth -= 1;
      }
    }),
  };
  return { api, rows, deletedUsers, versions, typeless, roles, writtenInTx };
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
    const { api, rows, deletedUsers, versions, typeless, roles, writtenInTx } =
      makePrismaShim();
    const principals = {
      markFamilyRevoked: jest.fn().mockResolvedValue(undefined),
      invalidate: jest.fn().mockResolvedValue(undefined),
    };
    const service = new TokenService(
      jwt,
      config,
      api as unknown as PrismaService,
      principals as unknown as PrincipalStatusService,
    );
    return {
      service,
      api,
      rows,
      jwt,
      config,
      deletedUsers,
      principals,
      versions,
      typeless,
      roles,
      writtenInTx,
    };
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

  describe("UX phase B1: an account with no type yet", () => {
    it("marks the access token (tp) and says so, read with the session version", async () => {
      const { service, jwt, typeless } = makeService();
      typeless.add("u1");

      const pair = await service.issuePair({ userId: "u1", role: "TALENT" });

      expect(pair.typePending).toBe(true);
      expect(jwt.decode(pair.accessToken)).toMatchObject({ tp: true });
      // The refresh token does not carry it: each rotation reads it afresh.
      expect(jwt.decode(pair.refreshToken)).not.toHaveProperty("tp");
    });

    it("leaves a typed account's token unmarked", async () => {
      const { service, jwt } = makeService();

      const pair = await service.issuePair({ userId: "u1", role: "TALENT" });

      expect(pair.typePending).toBe(false);
      expect(jwt.decode(pair.accessToken)).not.toHaveProperty("tp");
    });

    it("a rotation reads the state now: typed since the last pair, the new one is unmarked", async () => {
      const { service, jwt, typeless } = makeService();
      typeless.add("u1");
      const first = await service.issuePair({ userId: "u1", role: "TALENT" });
      typeless.delete("u1");

      const rotated = await service.rotate(first.refreshToken);

      expect(rotated.typePending).toBe(false);
      expect(jwt.decode(rotated.accessToken)).not.toHaveProperty("tp");
    });

    it("a rotation mints the role the account has now, not the one in the refresh token", async () => {
      const { service, jwt, roles } = makeService();
      const first = await service.issuePair({ userId: "u1", role: "TALENT" });
      roles.set("u1", "PRODUCER");

      const rotated = await service.rotate(first.refreshToken);

      expect(rotated.role).toBe("PRODUCER");
      expect(jwt.decode(rotated.accessToken)).toMatchObject({
        role: "PRODUCER",
      });
      expect(jwt.decode(rotated.refreshToken)).toMatchObject({
        role: "PRODUCER",
      });
    });

    it("refuses, without consuming it, a token whose account now has a role outside allowRoles", async () => {
      const { service, rows, roles } = makeService();
      const first = await service.issuePair({ userId: "u1", role: "TALENT" });
      roles.set("u1", "ADMIN");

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
  });

  describe("review 4: the session version", () => {
    it("stamps the account's session version on both tokens", async () => {
      const { service, jwt, versions } = makeService();
      versions.set("u1", 3);
      const pair = await service.issuePair({ userId: "u1", role: "TALENT" });
      expect(jwt.decode(pair.accessToken)).toMatchObject({ sv: 3 });
      expect(jwt.decode(pair.refreshToken)).toMatchObject({ sv: 3 });
    });

    it("issues nothing at a version the account has moved past", async () => {
      const { service, rows, versions } = makeService();
      versions.set("u1", 1);
      await expect(
        service.issuePair({ userId: "u1", role: "TALENT", sessionVersion: 0 }),
      ).rejects.toBeInstanceOf(SessionVersionChangedError);
      expect(rows.size).toBe(0);
      await expect(
        service.issuePair({ userId: "u1", role: "TALENT", sessionVersion: 1 }),
      ).resolves.toBeTruthy();
    });

    it("refuses to rotate a refresh token minted before the version moved, and ends its family", async () => {
      const { service, rows, jwt, versions, principals } = makeService();
      const first = await service.issuePair({ userId: "u1", role: "TALENT" });
      versions.set("u1", 1);

      const err = await service
        .rotate(first.refreshToken)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(RefreshTokenInvalidError);
      expect(rows.size).toBe(1);
      expect([...rows.values()][0].revokedAt).not.toBeNull();
      const { family } = jwt.decode(first.refreshToken) as { family: string };
      expect(principals.markFamilyRevoked).toHaveBeenCalledWith(family, 900);
    });

    it("rotates a token from before the version existed as version 0", async () => {
      const { service, rows, jwt, config } = makeService();
      const legacy = await jwt.signAsync(
        { sub: "u1", role: "TALENT", typ: "refresh", jti: "old", family: "f" },
        { secret: config.auth.refreshSecret, expiresIn: "1h" },
      );
      await service.issuePair({ userId: "u1", role: "TALENT" });
      const [row] = [...rows.values()];
      const { createHash } = await import("node:crypto");
      row.jtiHash = createHash("sha256").update("old").digest("hex");
      row.family = "f";

      const rotated = await service.rotate(legacy);
      expect(jwt.decode(rotated.refreshToken)).toMatchObject({ sv: 0 });
    });

    it("rotates in ONE transaction: the next pair is stored with the swap", async () => {
      const { service, api, rows, writtenInTx } = makeService();
      const first = await service.issuePair({ userId: "u1", role: "TALENT" });
      api.$transaction.mockClear();

      await service.rotate(first.refreshToken);

      expect(api.$transaction).toHaveBeenCalledTimes(1);
      const [old, next] = [...rows.values()];
      expect(writtenInTx.get(next.id)).toBe(true);
      expect(old.replacedById).toBe(next.jtiHash);
    });

    it("revokeAllSessionsForUser drops the cached principal status", async () => {
      const { service, principals } = makeService();
      await service.issuePair({ userId: "u1", role: "TALENT" });
      await service.revokeAllSessionsForUser("u1");
      expect(principals.invalidate).toHaveBeenCalledWith("u1");
    });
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

    it("admin rotation keeps the shorter TTLs", async () => {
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
