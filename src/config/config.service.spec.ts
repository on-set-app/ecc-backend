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

const productionEnv = (): NodeJS.ProcessEnv => ({
  ...validEnv(),
  NODE_ENV: "production",
  CRON_OIDC_AUDIENCE: "https://api-xyz.a.run.app",
  CRON_INVOKER_EMAIL: "scheduler@proj.iam.gserviceaccount.com",
  PROXY_SHARED_SECRET: "p".repeat(32),
  RESEND_API_KEY: "re_test_key",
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
      const svc = AppConfigService.fromProcessEnv(productionEnv());
      expect(svc.isProduction()).toBe(true);
      expect(svc.isTest()).toBe(false);
    });

    it("treats REDIS_URL as optional", () => {
      const env = validEnv();
      delete env.REDIS_URL;
      expect(AppConfigService.fromProcessEnv(env).redis.url).toBeUndefined();
    });

    it("requires the cron OIDC audience and invoker in production (cron over HTTP)", () => {
      const env = productionEnv();
      delete env.CRON_OIDC_AUDIENCE;
      delete env.CRON_INVOKER_EMAIL;
      expect(() => AppConfigService.fromProcessEnv(env)).toThrow(
        /CRON_OIDC_AUDIENCE[\s\S]*CRON_INVOKER_EMAIL/,
      );
    });

    it("exposes the cron, proxy, build and R2 endpoint settings", () => {
      const svc = AppConfigService.fromProcessEnv({
        ...productionEnv(),
        GIT_SHA: "abc1234",
        R2_ENDPOINT: "https://acct.eu.r2.cloudflarestorage.com",
      });
      expect(svc.cron).toEqual({
        mode: "http",
        oidcAudience: "https://api-xyz.a.run.app",
        invokerEmail: "scheduler@proj.iam.gserviceaccount.com",
      });
      expect(svc.proxy.sharedSecret).toBe("p".repeat(32));
      expect(svc.build.gitSha).toBe("abc1234");
      expect(svc.media.endpoint).toBe(
        "https://acct.eu.r2.cloudflarestorage.com",
      );
    });

    it("defaults the R2 endpoint to the account's global endpoint", () => {
      const svc = AppConfigService.fromProcessEnv(validEnv());
      expect(svc.media.endpoint).toBe("https://acct.r2.cloudflarestorage.com");
      expect(svc.cron.mode).toBe("in-process");
    });

    it("rejects a short PROXY_SHARED_SECRET", () => {
      expect(() =>
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          PROXY_SHARED_SECRET: "short",
        }),
      ).toThrow(/PROXY_SHARED_SECRET/);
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
      const env = productionEnv();
      delete env.RESEND_API_KEY;
      expect(() => AppConfigService.fromProcessEnv(env)).toThrow(
        /RESEND_API_KEY/,
      );
    });

    it("applies the login-code abuse defaults", () => {
      const svc = AppConfigService.fromProcessEnv(validEnv());
      expect(svc.otp.resendCooldownSeconds).toBe(30);
      expect(svc.otp.maxPerIpPerHour).toBe(30);
    });

    // Round 4 set 2: the email-first sign-up knobs.
    it("applies the email-status limits and the sign-up code hold defaults", () => {
      const svc = AppConfigService.fromProcessEnv(validEnv());
      expect(svc.emailStatus).toEqual({ maxPerHour: 10, maxPerIpPerHour: 30 });
      expect(svc.otp.signupHoldSeconds).toBe(900);
      expect(svc.otp.signupHoldMaxSeconds).toBe(1800);
    });

    it("reads the email-status limits and the sign-up code hold from the env", () => {
      const svc = AppConfigService.fromProcessEnv({
        ...validEnv(),
        EMAIL_STATUS_MAX_PER_HOUR: "4",
        EMAIL_STATUS_MAX_PER_IP_PER_HOUR: "12",
        OTP_SIGNUP_HOLD_SECONDS: "600",
        OTP_SIGNUP_HOLD_MAX_SECONDS: "1200",
      });
      expect(svc.emailStatus).toEqual({ maxPerHour: 4, maxPerIpPerHour: 12 });
      expect(svc.otp.signupHoldSeconds).toBe(600);
      expect(svc.otp.signupHoldMaxSeconds).toBe(1200);
    });

    describe("OTP_SIGNUP_HOLD_MAX_SECONDS >= OTP_TTL_SECONDS + OTP_SIGNUP_HOLD_SECONDS", () => {
      const withHold = (ttl: string, hold: string, max: string) => ({
        ...validEnv(),
        OTP_TTL_SECONDS: ttl,
        OTP_SIGNUP_HOLD_SECONDS: hold,
        OTP_SIGNUP_HOLD_MAX_SECONDS: max,
      });

      it("accepts the defaults (300 + 900 <= 1800) and an exact fit", () => {
        expect(() => AppConfigService.fromProcessEnv(validEnv())).not.toThrow();
        const exact = AppConfigService.fromProcessEnv(
          withHold("300", "900", "1200"),
        );
        expect(exact.otp.signupHoldMaxSeconds).toBe(1200);
      });

      it("refuses a cap one second short, naming the variable and the sum", () => {
        expect(() =>
          AppConfigService.fromProcessEnv(withHold("300", "900", "1199")),
        ).toThrow(
          /OTP_SIGNUP_HOLD_MAX_SECONDS: must be at least OTP_TTL_SECONDS \+ OTP_SIGNUP_HOLD_SECONDS \(300 \+ 900 = 1200\); got 1199/,
        );
      });

      it("checks against the defaults of whichever side is not set", () => {
        // A longer code TTL alone breaks the default 1800 cap (1000 + 900).
        expect(() =>
          AppConfigService.fromProcessEnv({
            ...validEnv(),
            OTP_TTL_SECONDS: "1000",
          }),
        ).toThrow(/OTP_SIGNUP_HOLD_MAX_SECONDS/);
        // So does a cap below the default sum.
        expect(() =>
          AppConfigService.fromProcessEnv({
            ...validEnv(),
            OTP_SIGNUP_HOLD_MAX_SECONDS: "900",
          }),
        ).toThrow(/= 1200\); got 900/);
      });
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

describe("ON-SET 2 security config (client links)", () => {
  it("requires PROXY_SHARED_SECRET in production only", () => {
    const prod = productionEnv();
    delete prod.PROXY_SHARED_SECRET;
    expect(() => AppConfigService.fromProcessEnv(prod)).toThrow(
      /PROXY_SHARED_SECRET/,
    );
    const dev = validEnv();
    delete dev.PROXY_SHARED_SECRET;
    expect(() => AppConfigService.fromProcessEnv(dev)).not.toThrow();
  });

  it("defaults CLIENT_LINK_BASE_URL per environment and refuses http in production", () => {
    expect(
      AppConfigService.fromProcessEnv(validEnv()).clientLinks.baseUrl,
    ).toBe("http://localhost:4000");
    expect(
      AppConfigService.fromProcessEnv(productionEnv()).clientLinks.baseUrl,
    ).toBe("https://api.on-set.app");
    expect(
      AppConfigService.fromProcessEnv({
        ...validEnv(),
        CLIENT_LINK_BASE_URL: "https://links.example/",
      }).clientLinks.baseUrl,
    ).toBe("https://links.example");
    expect(() =>
      AppConfigService.fromProcessEnv({
        ...productionEnv(),
        CLIENT_LINK_BASE_URL: "http://api.example",
      }),
    ).toThrow(/CLIENT_LINK_BASE_URL/);
  });

  describe("talent profile phase (B4): READINESS_MATCH_CAP", () => {
    it("is off by default, and when empty", () => {
      expect(AppConfigService.fromProcessEnv(validEnv()).readiness).toEqual({
        matchCap: false,
      });
      expect(
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          READINESS_MATCH_CAP: "",
        }).readiness.matchCap,
      ).toBe(false);
    });

    it("reads on and off", () => {
      for (const [raw, matchCap] of [
        ["on", true],
        ["off", false],
      ] as const) {
        expect(
          AppConfigService.fromProcessEnv({
            ...validEnv(),
            READINESS_MATCH_CAP: raw,
          }).readiness.matchCap,
        ).toBe(matchCap);
      }
    });

    it("refuses anything else, naming the variable", () => {
      expect(() =>
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          READINESS_MATCH_CAP: "true",
        }),
      ).toThrow(/READINESS_MATCH_CAP/);
    });
  });

  describe("UX phase B7: GUARDIAN_MINORS", () => {
    it("is off by default, and when empty", () => {
      expect(
        AppConfigService.fromProcessEnv(validEnv()).guardianMinors,
      ).toEqual({ enabled: false });
      expect(
        AppConfigService.fromProcessEnv({ ...validEnv(), GUARDIAN_MINORS: "" })
          .guardianMinors.enabled,
      ).toBe(false);
    });

    it("reads on and off", () => {
      for (const [raw, enabled] of [
        ["on", true],
        ["off", false],
      ] as const) {
        expect(
          AppConfigService.fromProcessEnv({
            ...validEnv(),
            GUARDIAN_MINORS: raw,
          }).guardianMinors.enabled,
        ).toBe(enabled);
      }
    });

    it("refuses anything else, naming the variable", () => {
      expect(() =>
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          GUARDIAN_MINORS: "yes",
        }),
      ).toThrow(/GUARDIAN_MINORS/);
    });
  });

  describe("Update 5: account deletion switches", () => {
    it("are both off by default, and when empty", () => {
      expect(
        AppConfigService.fromProcessEnv(validEnv()).accountDeletion,
      ).toEqual({ requireReauth: false, erasureEnabled: false });
      expect(
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          ACCOUNT_DELETE_REQUIRE_REAUTH: "",
          ACCOUNT_ERASURE_ENABLED: "",
        }).accountDeletion,
      ).toEqual({ requireReauth: false, erasureEnabled: false });
    });

    it("read on and off, each on its own", () => {
      expect(
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          ACCOUNT_DELETE_REQUIRE_REAUTH: "on",
        }).accountDeletion,
      ).toEqual({ requireReauth: true, erasureEnabled: false });
      expect(
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          ACCOUNT_ERASURE_ENABLED: "on",
          ACCOUNT_DELETE_REQUIRE_REAUTH: "off",
        }).accountDeletion,
      ).toEqual({ requireReauth: false, erasureEnabled: true });
    });

    it("refuse anything else, naming the variable", () => {
      expect(() =>
        AppConfigService.fromProcessEnv({
          ...validEnv(),
          ACCOUNT_ERASURE_ENABLED: "true",
        }),
      ).toThrow(/ACCOUNT_ERASURE_ENABLED/);
    });
  });

  describe("round 4: Apple/Google client ids", () => {
    it("defaults to no client ids", () => {
      const svc = AppConfigService.fromProcessEnv(validEnv());
      expect(svc.socialAuth).toEqual({
        appleClientIds: [],
        googleClientIds: [],
        appleSignInKey: null,
      });
    });

    it("boots in production with the Apple/Google client ids unset", () => {
      expect(() =>
        AppConfigService.fromProcessEnv(productionEnv()),
      ).not.toThrow();
    });

    it("reads comma-separated client ids, trimming and skipping blanks", () => {
      const svc = AppConfigService.fromProcessEnv({
        ...validEnv(),
        APPLE_CLIENT_IDS: "app.on-set, app.on-set.dev,,",
        GOOGLE_CLIENT_IDS: " web.apps.googleusercontent.com ",
      });
      expect(svc.socialAuth.appleClientIds).toEqual([
        "app.on-set",
        "app.on-set.dev",
      ]);
      expect(svc.socialAuth.googleClientIds).toEqual([
        "web.apps.googleusercontent.com",
      ]);
    });

    describe("Sign in with Apple key (disconnect on deletion)", () => {
      const PEM =
        "-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQg\n-----END PRIVATE KEY-----";
      const key = {
        APPLE_TEAM_ID: "ABCDE12345",
        APPLE_KEY_ID: "KEY1234567",
        APPLE_PRIVATE_KEY: PEM,
      };

      it("is null when unset or blank, in production too", () => {
        expect(
          AppConfigService.fromProcessEnv(productionEnv()).socialAuth
            .appleSignInKey,
        ).toBeNull();
        expect(
          AppConfigService.fromProcessEnv({
            ...validEnv(),
            APPLE_TEAM_ID: "",
            APPLE_KEY_ID: "",
            APPLE_PRIVATE_KEY: "",
          }).socialAuth.appleSignInKey,
        ).toBeNull();
      });

      it("reads all three, with literal \\n in the key read as newlines", () => {
        const svc = AppConfigService.fromProcessEnv({
          ...validEnv(),
          ...key,
          APPLE_PRIVATE_KEY: PEM.replace(/\n/g, "\\n"),
        });
        expect(svc.socialAuth.appleSignInKey).toEqual({
          teamId: "ABCDE12345",
          keyId: "KEY1234567",
          privateKey: PEM,
        });
      });

      it("refuses a partial key, a malformed id or a key that is not PEM", () => {
        for (const missing of Object.keys(key)) {
          expect(() =>
            AppConfigService.fromProcessEnv({
              ...validEnv(),
              ...key,
              [missing]: undefined,
            }),
          ).toThrow(/together/);
        }
        expect(() =>
          AppConfigService.fromProcessEnv({
            ...validEnv(),
            ...key,
            APPLE_TEAM_ID: "abc",
          }),
        ).toThrow(/Team ID/);
        expect(() =>
          AppConfigService.fromProcessEnv({
            ...validEnv(),
            ...key,
            APPLE_PRIVATE_KEY: "not a key",
          }),
        ).toThrow(/PEM/);
      });
    });

    it("ignores a PASSWORD_RESET_URL_BASE left in the environment (UX phase B1: no reset links)", () => {
      expect(() =>
        AppConfigService.fromProcessEnv({
          ...productionEnv(),
          PASSWORD_RESET_URL_BASE: "http://on-set.app/reset-password",
        }),
      ).not.toThrow();
    });
  });
});
