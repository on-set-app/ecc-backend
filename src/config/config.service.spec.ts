import { AppConfigService } from "./config.service";

const validEnv = (): NodeJS.ProcessEnv => ({
  NODE_ENV: "test",
  PORT: "4000",
  DATABASE_URL: "postgresql://user:pass@localhost:5432/ecc_test",
  REDIS_URL: "redis://localhost:6379/0",
  JWT_ACCESS_SECRET: "a".repeat(32),
  JWT_REFRESH_SECRET: "b".repeat(32),
  OTP_HMAC_SECRET: "o".repeat(32),
  R2_ACCOUNT_ID: "acct",
  R2_ACCESS_KEY_ID: "key",
  R2_SECRET_ACCESS_KEY: "secret",
  R2_BUCKET: "ecc-media",
  R2_PUBLIC_BASE_URL: "https://media.example.com",
  CORS_ALLOWED_ORIGINS: "https://app.example.com, https://admin.example.com",
});

describe("AppConfigService", () => {
  describe("fromProcessEnv", () => {
    it("parses a valid env into a grouped config", () => {
      const svc = AppConfigService.fromProcessEnv(validEnv());

      expect(svc.env).toBe("test");
      expect(svc.port).toBe(4000);
      expect(svc.db.url).toMatch(/^postgresql:/);
      expect(svc.redis.url).toMatch(/^redis:/);
      expect(svc.auth.accessSecret.length).toBeGreaterThanOrEqual(32);
      expect(svc.media.bucket).toBe("ecc-media");
      expect(svc.corsOrigins).toEqual([
        "https://app.example.com",
        "https://admin.example.com",
      ]);
    });

    it("applies defaults for optional fields", () => {
      const env = validEnv();
      delete env.PORT;
      delete env.OTP_TTL_SECONDS;
      delete env.OTP_MAX_PER_HOUR;
      delete env.RATE_LIMIT_SEARCH_PER_HOUR;
      delete env.LOG_LEVEL;

      const svc = AppConfigService.fromProcessEnv(env);

      expect(svc.port).toBe(3000);
      expect(svc.logLevel).toBe("info");
      expect(svc.otp.ttlSeconds).toBe(300);
      expect(svc.otp.maxPerHour).toBe(5);
      expect(svc.rateLimits.searchPerHour).toBe(120);
    });

    it("reports NODE_ENV helpers", () => {
      const svc = AppConfigService.fromProcessEnv({
        ...validEnv(),
        NODE_ENV: "production",
        RESEND_API_KEY: "re_test_key",
      });
      expect(svc.isProduction()).toBe(true);
      expect(svc.isTest()).toBe(false);
    });

    it("sends login codes through Resend when RESEND_API_KEY is set", () => {
      const svc = AppConfigService.fromProcessEnv({
        ...validEnv(),
        RESEND_API_KEY: "re_test_key",
        EMAIL_FROM: "ON-SET <no-reply@on-set.app>",
      });
      expect(svc.email).toEqual({
        provider: "resend",
        resendApiKey: "re_test_key",
        from: "ON-SET <no-reply@on-set.app>",
      });
    });

    it("logs login codes instead of sending them when no key is set (dev, tests)", () => {
      const svc = AppConfigService.fromProcessEnv(validEnv());
      expect(svc.email.provider).toBe("log");
      expect(svc.email.from).toBe("ON-SET <no-reply@on-set.app>");
    });

    it("refuses the log email adapter in production (nobody could sign in)", () => {
      expect(() =>
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          NODE_ENV: "production",
        }),
      ).toThrow(/RESEND_API_KEY/);
    });

    it("applies the login-code abuse defaults", () => {
      const svc = AppConfigService.fromProcessEnv(validEnv());
      expect(svc.otp.resendCooldownSeconds).toBe(30);
      expect(svc.otp.maxPerIpPerHour).toBe(30);
    });

    it("throws a descriptive error when a required secret is missing", () => {
      const env = validEnv();
      delete env.JWT_ACCESS_SECRET;

      expect(() => AppConfigService.fromProcessEnv(env)).toThrow(
        /JWT_ACCESS_SECRET/,
      );
    });

    it("throws when JWT secret is too short", () => {
      expect(() =>
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          JWT_REFRESH_SECRET: "short",
        }),
      ).toThrow(/JWT_REFRESH_SECRET/);
    });

    it("rejects placeholder secrets even when length is valid", () => {
      expect(() =>
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          JWT_ACCESS_SECRET: "replace_me_with_a_32_byte_minimum_random_string",
        }),
      ).toThrow(/JWT_ACCESS_SECRET/);
    });

    it("requires OTP_HMAC_SECRET distinct from JWT secrets at startup", () => {
      const env = validEnv();
      delete env.OTP_HMAC_SECRET;
      expect(() => AppConfigService.fromProcessEnv(env)).toThrow(
        /OTP_HMAC_SECRET/,
      );
    });

    it("throws when DATABASE_URL is malformed", () => {
      expect(() =>
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          DATABASE_URL: "not-a-url",
        }),
      ).toThrow(/DATABASE_URL/);
    });

    it("parses empty CORS_ALLOWED_ORIGINS to an empty list", () => {
      const svc = AppConfigService.fromProcessEnv({
        ...validEnv(),
        CORS_ALLOWED_ORIGINS: "",
      });
      expect(svc.corsOrigins).toEqual([]);
    });
  });
});
