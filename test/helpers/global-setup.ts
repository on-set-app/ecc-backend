import { execSync } from "node:child_process";

// Port 5433, not 5432: local development runs against a native Postgres
// cluster on 5433. The 5432 default this replaced pointed at nothing, so a
// developer following it got a connection error rather than a test run.
// Override with TEST_DATABASE_URL when the cluster lives elsewhere.
const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/ecc_test?schema=public";
const TEST_REDIS_URL =
  process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";

export default async function globalSetup(): Promise<void> {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.REDIS_URL = TEST_REDIS_URL;
  process.env.NODE_ENV = "test";
  process.env.LOG_LEVEL = "fatal";
  process.env.JWT_ACCESS_SECRET ??=
    "integration_test_access_secret_value_min_32_chars";
  process.env.JWT_REFRESH_SECRET ??=
    "integration_test_refresh_secret_value_min_32_chars";
  process.env.JWT_ACCESS_TTL ??= "15m";
  process.env.JWT_REFRESH_TTL ??= "30d";
  process.env.OTP_HMAC_SECRET ??=
    "integration_test_otp_hmac_secret_value_min_32_chars";
  // No RESEND_API_KEY: the app wires the log adapter; tests override the
  // email port with a capturing one (test/helpers/test-app.ts).
  process.env.RESEND_API_KEY = "";
  // Integration suites sign in many times per address; the cooldown has its
  // own test in email-otp.spec.ts with an explicit value.
  process.env.OTP_RESEND_COOLDOWN_SECONDS = "0";
  // Every suite signs in from 127.0.0.1; the per-IP limit is tested on its
  // own with an explicit value.
  process.env.OTP_MAX_PER_IP_PER_HOUR = "100000";
  process.env.EMAIL_STATUS_MAX_PER_IP_PER_HOUR = "100000";
  // Force the dev OTP bypass OFF for integration runs.
  //
  // Prisma's client loads the project's .env when it initialises, which
  // happens during app bootstrap — after this file has run. So deleting the
  // variable here would not stick: .env would put OTP_DEV_FIXED_CODE=000000
  // straight back, otp.service would short-circuit, and no code would ever
  // reach the EmailPort. That is exactly what made the auth-flow suite fail
  // while the endpoint still answered 204.
  //
  // dotenv never overwrites a variable that is already set, so assigning the
  // empty string wins — and the env schema preprocesses '' to undefined.
  // The point is that these tests exercise the real code path, delivery
  // through the port included, rather than a developer's local bypass.
  process.env.OTP_DEV_FIXED_CODE = "";
  process.env.R2_ACCOUNT_ID ??= "test-account";
  process.env.R2_ACCESS_KEY_ID ??= "test-access-key";
  process.env.R2_SECRET_ACCESS_KEY ??= "test-secret-key";
  process.env.R2_BUCKET ??= "ecc-test";
  process.env.R2_PUBLIC_BASE_URL ??= "https://example.test/media";

  if (process.env.SENTRY_DSN === "" || process.env.SENTRY_DSN === undefined) {
    delete process.env.SENTRY_DSN;
  }

  execSync("pnpm prisma migrate deploy --schema=prisma/schema.prisma", {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "inherit",
  });
}
