import { execSync } from 'node:child_process';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';

declare global {
  // eslint-disable-next-line no-var
  var __PG_CONTAINER__: StartedPostgreSqlContainer | undefined;
  // eslint-disable-next-line no-var
  var __REDIS_CONTAINER__: StartedRedisContainer | undefined;
}

export default async function globalSetup(): Promise<void> {
  const pg = await new PostgreSqlContainer('postgres:16-alpine')
    .withDatabase('ecc_test')
    .withUsername('ecc')
    .withPassword('ecc_test_password')
    .start();
  const redis = await new RedisContainer('redis:7-alpine').start();

  const dbUrl = `postgresql://${pg.getUsername()}:${pg.getPassword()}@${pg.getHost()}:${pg.getPort()}/${pg.getDatabase()}`;
  const redisUrl = `redis://${redis.getHost()}:${redis.getPort()}/0`;

  process.env.DATABASE_URL = dbUrl;
  process.env.REDIS_URL = redisUrl;
  process.env.NODE_ENV = 'test';

  execSync('pnpm prisma migrate deploy --schema=prisma/schema.prisma', {
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: 'inherit',
  });

  global.__PG_CONTAINER__ = pg;
  global.__REDIS_CONTAINER__ = redis;
}
