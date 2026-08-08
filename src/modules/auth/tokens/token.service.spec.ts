import { JwtService } from '@nestjs/jwt';

import type { AppConfig } from '../../../config/env.schema';
import { AppConfigService } from '../../../config/config.service';
import {
  RefreshTokenInvalidError,
  RefreshTokenReusedError,
} from '../../../common/errors/domain-errors';
import type { PrismaService } from '../../../infra/prisma/prisma.service';

import { TokenService } from './token.service';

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
          if (!row) throw new Error('not found');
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
            const matchesFamily = where.family === undefined || row.family === where.family;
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

  const api = {
    refreshToken,
    $transaction: jest.fn(<T,>(fn: (tx: { refreshToken: typeof refreshToken }) => Promise<T>) =>
      fn({ refreshToken }),
    ),
  };
  return { api, rows };
}

function makeConfig(): AppConfigService {
  const cfg: AppConfig = {
    env: 'test',
    port: 3000,
    logLevel: 'info',
    corsOrigins: [],
    sentryDsn: undefined,
    db: { url: 'postgresql://test' },
    redis: { url: 'redis://test' },
    auth: {
      accessSecret: 'a'.repeat(32),
      refreshSecret: 'r'.repeat(32),
      accessTtl: '15m',
      refreshTtl: '30d',
    },
    sms: { provider: 'stub', apiKey: undefined, from: undefined },
    media: {
      accountId: 'a',
      accessKeyId: 'b',
      secretAccessKey: 'c',
      bucket: 'd',
      publicBaseUrl: 'https://cdn.test',
    },
    otp: { ttlSeconds: 300, maxPerHour: 5, hmacSecret: 'o'.repeat(32), devFixedCode: undefined },
    plans: { producerProMonthlyEgp: null },
    rateLimits: { searchPerHour: 120 },
  };
  return AppConfigService.fromValues(cfg);
}

describe('TokenService', () => {
  function makeService() {
    const config = makeConfig();
    const jwt = new JwtService({});
    const { api, rows } = makePrismaShim();
    const service = new TokenService(jwt, config, api as unknown as PrismaService);
    return { service, api, rows, jwt, config };
  }

  it('issues an access/refresh pair and persists the refresh jti', async () => {
    const { service, rows } = makeService();
    const pair = await service.issuePair({ userId: 'u1', role: 'TALENT' });

    expect(pair.accessToken).toBeTruthy();
    expect(pair.refreshToken).toBeTruthy();
    expect(pair.expiresIn).toBe(900);
    expect(rows.size).toBe(1);
    const [row] = [...rows.values()];
    expect(row.userId).toBe('u1');
    expect(row.revokedAt).toBeNull();
  });

  it('rotates the pair, revokes the previous refresh, and keeps the family', async () => {
    const { service, rows } = makeService();
    const first = await service.issuePair({ userId: 'u1', role: 'TALENT' });

    const rotated = await service.rotate(first.refreshToken);

    expect(rotated.userId).toBe('u1');
    expect(rotated.role).toBe('TALENT');
    expect(rows.size).toBe(2);
    const families = new Set([...rows.values()].map((r) => r.family));
    expect(families.size).toBe(1);
    const revoked = [...rows.values()].filter((r) => r.revokedAt !== null);
    expect(revoked).toHaveLength(1);
  });

  it('rejects reuse of an already-rotated refresh token and revokes the family', async () => {
    const { service, rows } = makeService();
    const first = await service.issuePair({ userId: 'u1', role: 'TALENT' });
    await service.rotate(first.refreshToken);

    await expect(service.rotate(first.refreshToken)).rejects.toBeInstanceOf(
      RefreshTokenReusedError,
    );

    const active = [...rows.values()].filter((r) => r.revokedAt === null);
    expect(active).toHaveLength(0);
  });

  it('rejects an unknown refresh token', async () => {
    const { service, jwt, config } = makeService();
    const orphan = await jwt.signAsync(
      { sub: 'u2', role: 'TALENT', typ: 'refresh', jti: 'ghost', family: 'g' },
      { secret: config.auth.refreshSecret, expiresIn: '1h' },
    );

    await expect(service.rotate(orphan)).rejects.toBeInstanceOf(RefreshTokenInvalidError);
  });

  it('rejects a tampered / invalid-signature refresh token', async () => {
    const { service } = makeService();
    await expect(service.rotate('not.a.jwt')).rejects.toBeInstanceOf(RefreshTokenInvalidError);
  });
});
