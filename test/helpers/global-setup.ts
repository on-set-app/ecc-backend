import { execSync } from 'node:child_process';

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://postgres:postgres@localhost:5432/ecc_test?schema=public';
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15';

export default async function globalSetup(): Promise<void> {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.REDIS_URL = TEST_REDIS_URL;
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'fatal';
  process.env.JWT_ACCESS_SECRET ??= 'integration_test_access_secret_value_min_32_chars';
  process.env.JWT_REFRESH_SECRET ??= 'integration_test_refresh_secret_value_min_32_chars';
  process.env.JWT_ACCESS_TTL ??= '15m';
  process.env.JWT_REFRESH_TTL ??= '30d';
  process.env.OTP_HMAC_SECRET ??= 'integration_test_otp_hmac_secret_value_min_32_chars';
  process.env.SMS_PROVIDER ??= 'stub';
  process.env.R2_ACCOUNT_ID ??= 'test-account';
  process.env.R2_ACCESS_KEY_ID ??= 'test-access-key';
  process.env.R2_SECRET_ACCESS_KEY ??= 'test-secret-key';
  process.env.R2_BUCKET ??= 'ecc-test';
  process.env.R2_PUBLIC_BASE_URL ??= 'https://example.test/media';

  if (process.env.SENTRY_DSN === '' || process.env.SENTRY_DSN === undefined) {
    delete process.env.SENTRY_DSN;
  }

  execSync('pnpm prisma migrate deploy --schema=prisma/schema.prisma', {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: 'inherit',
  });
}
