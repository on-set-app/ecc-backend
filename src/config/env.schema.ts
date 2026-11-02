import { z } from "zod";

import {
  CRON_MODES,
  type CronMode,
  resolveCronMode,
} from "../infra/cron/cron.constants";

const PLACEHOLDER_RE =
  /(replace[_-]?me|placeholder|changeme|change[_-]?this|your[_-]?secret[_-]?here)/i;

const Secret = z
  .string()
  .min(32, "must be at least 32 characters")
  .refine((v) => !PLACEHOLDER_RE.test(v), {
    message:
      "must not contain a placeholder value (replace_me, changeme, placeholder, …)",
  });

const optionalString = z.preprocess(
  (v) => (v === "" ? undefined : v),
  z.string().optional(),
);

// Env flags are strings; only "true" and "1" switch one on.
const ENV_FLAG_TRUE_VALUES: ReadonlySet<string> = new Set(["true", "1"]);
const EnvFlag = z
  .string()
  .optional()
  .transform((v) => v !== undefined && ENV_FLAG_TRUE_VALUES.has(v.trim()));

const EnvObject = z.object({
  NODE_ENV: z
    .enum(["development", "test", "staging", "production"])
    .default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  DATABASE_URL: z.string().url(),

  // Optional since the Cloud Run move: nothing outside auth uses Redis, and
  // auth connects lazily, only when it is set.
  REDIS_URL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().url().optional(),
  ),

  // Who fires the sweeps: Cloud Scheduler over HTTP (production default) or
  // @nestjs/schedule timers inside the process (everything else).
  CRON_MODE: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum([CRON_MODES.HTTP, CRON_MODES.IN_PROCESS]).optional(),
  ),
  // POST /v1/internal/cron/:name accepts only a Google OIDC token minted for
  // this audience (the Cloud Run service URL) by this service account.
  CRON_OIDC_AUDIENCE: optionalString,
  CRON_INVOKER_EMAIL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().email().optional(),
  ),

  // Shared with the Cloudflare Worker in front of the API. When a request
  // carries it, the Worker's X-Client-IP header is trusted as the client IP.
  PROXY_SHARED_SECRET: z.preprocess(
    (v) => (v === "" ? undefined : v),
    Secret.optional(),
  ),

  // Build identity, reported by /v1/health/live so a deploy gate can check
  // the right revision is answering.
  GIT_SHA: optionalString,

  JWT_ACCESS_SECRET: Secret,
  JWT_REFRESH_SECRET: Secret,
  JWT_ACCESS_TTL: z.string().default("15m"),
  JWT_REFRESH_TTL: z.string().default("30d"),
  // Admin sessions are deliberately short: the back-office can approve
  // identity documents, so a forgotten browser tab must die within a shift.
  JWT_ADMIN_ACCESS_TTL: z.string().default("10m"),
  JWT_ADMIN_REFRESH_TTL: z.string().default("12h"),
  // Shown to suspended users as the appeal route.
  SUPPORT_CONTACT_EMAIL: z.string().email().default("support@on-set.app"),

  OTP_HMAC_SECRET: Secret,

  // Phone OTP sign-in. Off by default: login is email + OTP, and the SMS
  // port stays in place behind this flag. Only when it is on does production
  // refuse the stub provider.
  PHONE_OTP_ENABLED: EnvFlag,
  // Decision C (2026-09-15): Twilio. The stub logs the code and is refused
  // in production below while phone OTP is enabled.
  SMS_PROVIDER: z.enum(["twilio", "stub"]).default("stub"),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  // Either a Messaging Service SID or a plain sender (alphanumeric ID or
  // E.164 number); the Messaging Service wins when both are set.
  TWILIO_MESSAGING_SERVICE_SID: z.string().optional(),
  SMS_FROM: z.string().optional(),

  R2_ACCOUNT_ID: z.string().min(1),
  R2_ACCESS_KEY_ID: z.string().min(1),
  R2_SECRET_ACCESS_KEY: z.string().min(1),
  R2_BUCKET: z.string().min(1),
  R2_PUBLIC_BASE_URL: z.string().url(),
  // S3 API endpoint. Defaults to https://<account>.r2.cloudflarestorage.com;
  // set it for a jurisdiction bucket (https://<account>.eu.r2.cloudflarestorage.com).
  R2_ENDPOINT: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().url().optional(),
  ),

  SENTRY_DSN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().url().optional(),
  ),
  LOG_LEVEL: z
    .enum(["trace", "debug", "info", "warn", "error", "fatal"])
    .default("info"),

  OTP_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  OTP_MAX_PER_HOUR: z.coerce.number().int().positive().default(5),
  OTP_DEV_FIXED_CODE: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
  ),

  RATE_LIMIT_SEARCH_PER_HOUR: z.coerce.number().int().positive().default(120),
  // ON-SET Phase 9 — the producer plan preview's monthly price. UNSET by
  // design: the figure has not been confirmed, and the preview screen says
  // pricing is not final rather than rendering a placeholder as though it
  // were settled. Set this once the number is agreed.
  PRODUCER_PLAN_PRICE_EGP: z.coerce.number().int().positive().optional(),

  CORS_ALLOWED_ORIGINS: z
    .string()
    .default("")
    .transform((raw) =>
      raw
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    ),
});

export const EnvSchema = EnvObject.superRefine((env, ctx) => {
  if (env.SMS_PROVIDER === "twilio") {
    for (const key of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"] as const) {
      if (!env[key]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: "required when SMS_PROVIDER=twilio",
        });
      }
    }
    if (!env.TWILIO_MESSAGING_SERVICE_SID && !env.SMS_FROM) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SMS_FROM"],
        message:
          "set SMS_FROM or TWILIO_MESSAGING_SERVICE_SID when SMS_PROVIDER=twilio",
      });
    }
  }
  if (
    env.NODE_ENV === "production" &&
    env.PHONE_OTP_ENABLED &&
    env.SMS_PROVIDER === "stub"
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SMS_PROVIDER"],
      message:
        "the stub SMS provider cannot run in production with PHONE_OTP_ENABLED — nobody could sign in by phone",
    });
  }
  // Without these, the cron endpoint refuses every call and no sweep runs.
  if (env.NODE_ENV === "production" && cronModeOf(env) === CRON_MODES.HTTP) {
    for (const key of ["CRON_OIDC_AUDIENCE", "CRON_INVOKER_EMAIL"] as const) {
      if (!env[key]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: "required in production when CRON_MODE=http",
        });
      }
    }
  }
});

function cronModeOf(env: z.infer<typeof EnvObject>): CronMode {
  return resolveCronMode({ NODE_ENV: env.NODE_ENV, CRON_MODE: env.CRON_MODE });
}

export type Env = z.infer<typeof EnvSchema>;

export interface CronConfig {
  readonly mode: CronMode;
  readonly oidcAudience: string | undefined;
  readonly invokerEmail: string | undefined;
}

export interface ProxyConfig {
  /** Unset: the X-Client-IP header is never trusted. */
  readonly sharedSecret: string | undefined;
}

export interface BuildConfig {
  readonly gitSha: string | undefined;
}

export function r2EndpointFor(accountId: string): string {
  return `https://${accountId}.r2.cloudflarestorage.com`;
}

export interface AppConfig {
  readonly env: Env["NODE_ENV"];
  readonly port: number;
  readonly logLevel: Env["LOG_LEVEL"];
  readonly corsOrigins: readonly string[];
  readonly sentryDsn: string | undefined;
  readonly db: {
    readonly url: string;
  };
  readonly redis: {
    /** Unset when the deployment runs without Redis. */
    readonly url: string | undefined;
  };
  // The deploy-time groups below are optional in the type so hand-built
  // fixtures (AppConfigService.fromValues) need not spell them out;
  // buildAppConfig always fills them and AppConfigService applies defaults.
  readonly cron?: CronConfig;
  readonly proxy?: ProxyConfig;
  readonly build?: BuildConfig;
  readonly auth: {
    readonly accessSecret: string;
    readonly refreshSecret: string;
    readonly accessTtl: string;
    readonly refreshTtl: string;
    readonly adminAccessTtl: string;
    readonly adminRefreshTtl: string;
  };
  readonly sms: {
    /** Phone OTP sign-in; off (undefined) by default: login is email + OTP. */
    readonly phoneOtpEnabled?: boolean;
    readonly provider: Env["SMS_PROVIDER"];
    readonly from: string | undefined;
    readonly twilio: {
      readonly accountSid: string | undefined;
      readonly authToken: string | undefined;
      readonly messagingServiceSid: string | undefined;
    };
  };
  readonly media: {
    readonly accountId: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly bucket: string;
    readonly publicBaseUrl: string;
    /** S3 API endpoint; defaults to the account's global R2 endpoint. */
    readonly endpoint?: string;
  };
  readonly otp: {
    readonly ttlSeconds: number;
    readonly maxPerHour: number;
    readonly hmacSecret: string;
    readonly devFixedCode: string | undefined;
  };
  readonly plans: {
    /** Null until PRODUCER_PLAN_PRICE_EGP is configured. */
    readonly producerProMonthlyEgp: number | null;
  };
  readonly rateLimits: {
    readonly searchPerHour: number;
  };
  readonly support: {
    /** Appeal route shown to suspended users. */
    readonly contactEmail: string;
  };
}

export function buildAppConfig(env: Env): AppConfig {
  return {
    env: env.NODE_ENV,
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    corsOrigins: Object.freeze([...env.CORS_ALLOWED_ORIGINS]),
    sentryDsn: env.SENTRY_DSN,
    db: { url: env.DATABASE_URL },
    redis: { url: env.REDIS_URL },
    cron: {
      mode: cronModeOf(env),
      oidcAudience: env.CRON_OIDC_AUDIENCE,
      invokerEmail: env.CRON_INVOKER_EMAIL,
    },
    proxy: { sharedSecret: env.PROXY_SHARED_SECRET },
    build: { gitSha: env.GIT_SHA },
    auth: {
      accessSecret: env.JWT_ACCESS_SECRET,
      refreshSecret: env.JWT_REFRESH_SECRET,
      accessTtl: env.JWT_ACCESS_TTL,
      refreshTtl: env.JWT_REFRESH_TTL,
      adminAccessTtl: env.JWT_ADMIN_ACCESS_TTL,
      adminRefreshTtl: env.JWT_ADMIN_REFRESH_TTL,
    },
    sms: {
      phoneOtpEnabled: env.PHONE_OTP_ENABLED,
      provider: env.SMS_PROVIDER,
      from: env.SMS_FROM,
      twilio: {
        accountSid: env.TWILIO_ACCOUNT_SID,
        authToken: env.TWILIO_AUTH_TOKEN,
        messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID,
      },
    },
    media: {
      accountId: env.R2_ACCOUNT_ID,
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
      bucket: env.R2_BUCKET,
      publicBaseUrl: env.R2_PUBLIC_BASE_URL,
      endpoint: env.R2_ENDPOINT ?? r2EndpointFor(env.R2_ACCOUNT_ID),
    },
    otp: {
      ttlSeconds: env.OTP_TTL_SECONDS,
      maxPerHour: env.OTP_MAX_PER_HOUR,
      hmacSecret: env.OTP_HMAC_SECRET,
      devFixedCode:
        env.NODE_ENV === "production" ? undefined : env.OTP_DEV_FIXED_CODE,
    },
    plans: {
      producerProMonthlyEgp: env.PRODUCER_PLAN_PRICE_EGP ?? null,
    },
    rateLimits: {
      searchPerHour: env.RATE_LIMIT_SEARCH_PER_HOUR,
    },
    support: {
      contactEmail: env.SUPPORT_CONTACT_EMAIL,
    },
  };
}

export function parseEnv(raw: NodeJS.ProcessEnv): AppConfig {
  const parsed = EnvSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return buildAppConfig(parsed.data);
}
