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

// A comma-separated list ("a, b,,c" → ["a", "b", "c"]); unset or "" → [].
const csvList = z
  .string()
  .default("")
  .transform((raw) =>
    raw
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );

// UX phase B7: GUARDIAN_MINORS, shared with scripts/close-minor-roles.ts so
// the script reads the switch by the same rule as the app.
export const GuardianMinorsSwitch = z.preprocess(
  (v) => (v === "" ? undefined : v),
  z.enum(["on", "off"]).default("off"),
);

const EnvObject = z.object({
  NODE_ENV: z
    .enum(["development", "test", "staging", "production"])
    .default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  DATABASE_URL: z.string().url(),
  // Deployment lifecycle is independent of NODE_ENV (Cloud Run still uses production runtime settings).
  DIDIT_ENVIRONMENT: z
    .enum(["disabled", "sandbox", "live"])
    .default("disabled"),
  DIDIT_API_KEY: optionalString,
  DIDIT_WEBHOOK_SECRET: optionalString,
  DIDIT_WORKFLOW_ID: optionalString,
  DIDIT_APPLICATION_ID: optionalString,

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

  // 2026-11-02: login codes go by email through Resend (EU region domain).
  // Without a key the backend logs the code instead of sending it — fine for
  // development and tests, refused in production below.
  RESEND_API_KEY: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().min(1).optional(),
  ),
  EMAIL_FROM: z.string().min(3).default("ON-SET <no-reply@on-set.app>"),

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
  // Per source IP, across addresses. Generous: Egyptian mobile carriers put
  // many people behind one address.
  OTP_MAX_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(30),
  // A new code for the same address cannot be sent sooner than this.
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(0).default(30),
  // Round 4 set 2 (§1.3): after verify answers SIGNUP_REQUIRED (correct code,
  // no finished account) the code is kept usable for at least this long, so
  // the app's account-type, consent and name screens fit before the final
  // verify with the same code — but never past issue time + the max below.
  OTP_SIGNUP_HOLD_SECONDS: z.coerce.number().int().positive().default(900),
  OTP_SIGNUP_HOLD_MAX_SECONDS: z.coerce.number().int().positive().default(1800),
  // Round 4 set 2 (§1.1): POST /auth/email/status, per address and per source
  // IP, in separate buckets from the code requests above.
  EMAIL_STATUS_MAX_PER_HOUR: z.coerce.number().int().positive().default(10),
  EMAIL_STATUS_MAX_PER_IP_PER_HOUR: z.coerce
    .number()
    .int()
    .positive()
    .default(30),
  OTP_DEV_FIXED_CODE: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
  ),

  // Round 4: Apple and Google sign-in (docs/round-4/AUTH-CONTRACT.md). The
  // token audiences the API accepts, comma-separated: for Apple the iOS
  // bundle id (app.on-set) and any Services ID; for Google the Web client ID
  // and the iOS client ID. Not secrets. Empty (the default): that provider's
  // endpoint answers 503 AUTH_PROVIDER_NOT_CONFIGURED and accepts no token.
  APPLE_CLIENT_IDS: csvList,
  GOOGLE_CLIENT_IDS: csvList,
  // Sign in with Apple disconnect (Apple's token revoke on account deletion).
  // The "Sign in with Apple" key from the Apple Developer account: the Team
  // ID, the key's Key ID and the .p8 file's PEM text (a secret; literal "\n"
  // are read as newlines). All three or none: unset (the default), nothing
  // calls Apple and account deletion skips the revoke.
  APPLE_TEAM_ID: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^[A-Z0-9]{10}$/, "must be the 10-character Team ID")
      .optional(),
  ),
  APPLE_KEY_ID: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^[A-Z0-9]{10}$/, "must be the 10-character Key ID")
      .optional(),
  ),
  APPLE_PRIVATE_KEY: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .transform((v) => v.replace(/\\n/g, "\n").trim())
      .refine((v) => v.includes("-----BEGIN PRIVATE KEY-----"), {
        message: "must be the .p8 file's PEM text",
      })
      .optional(),
  ),

  RATE_LIMIT_SEARCH_PER_HOUR: z.coerce.number().int().positive().default(120),
  // ON-SET Phase 9 — the producer plan preview's monthly price. UNSET by
  // design: the figure has not been confirmed, and the preview screen says
  // pricing is not final rather than rendering a placeholder as though it
  // were settled. Set this once the number is agreed.
  PRODUCER_PLAN_PRICE_EGP: z.coerce.number().int().positive().optional(),

  // ON-SET 2 (R-18): the origin client links are built on
  // (`${CLIENT_LINK_BASE_URL}/p/<id>.<sig>`). The API serves the page itself,
  // so this is the API's public origin. Unset: https://api.on-set.app in
  // production, http://localhost:<PORT> everywhere else.
  CLIENT_LINK_BASE_URL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .url()
      .refine((v) => /^https?:\/\//.test(v), { message: "must be http(s)" })
      .optional(),
  ),

  // Talent profile phase (B4): the readiness cap on role match scores (one
  // point under Strong for a talent ready for none of the role's tabs).
  // "off" (default) until the app build with the readiness checklist is out:
  // at deploy nobody is ready, and older builds cannot enter the new inputs.
  // Ready-first search and tabReady do not depend on it.
  READINESS_MATCH_CAP: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["on", "off"]).default("off"),
  ),

  // UX phase B7: guardian-managed minor profiles and roles for them. "off"
  // (default) keeps today's rule that every account and role is for adults.
  GUARDIAN_MINORS: GuardianMinorsSwitch,

  // Update 5: account deletion. ACCOUNT_DELETE_REQUIRE_REAUTH "on" makes the
  // old unconfirmed DELETE /v1/me answer 403 REAUTH_REQUIRED (turn it on once
  // app versions without the confirmation are gone). ACCOUNT_ERASURE_ENABLED
  // "on" lets the erase job remove accounts deleted more than
  // ACCOUNT_RESTORE_WINDOW_DAYS (30) ago. Both "off" by default. The day-7
  // release of held offers and applications is not behind either switch.
  ACCOUNT_DELETE_REQUIRE_REAUTH: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["on", "off"]).default("off"),
  ),
  ACCOUNT_ERASURE_ENABLED: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["on", "off"]).default("off"),
  ),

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
  // Sign in with Apple disconnect: a partial key would sign nothing.
  const appleKeyParts = [
    "APPLE_TEAM_ID",
    "APPLE_KEY_ID",
    "APPLE_PRIVATE_KEY",
  ] as const;
  if (appleKeyParts.some((key) => env[key] !== undefined)) {
    for (const key of appleKeyParts) {
      if (env[key] === undefined)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message:
            "set APPLE_TEAM_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY together",
        });
    }
  }
  if (env.DIDIT_ENVIRONMENT !== "disabled") {
    for (const key of [
      "DIDIT_API_KEY",
      "DIDIT_WEBHOOK_SECRET",
      "DIDIT_WORKFLOW_ID",
      "DIDIT_APPLICATION_ID",
    ] as const) {
      if (!env[key])
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: "required when Didit is enabled",
        });
    }
  }
  if (env.NODE_ENV === "production" && !env.RESEND_API_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["RESEND_API_KEY"],
      message:
        "required in production — without it login codes are only logged and nobody could sign in",
    });
  }
  // Without it the Cloudflare Worker's client-IP header is never trusted, so
  // every request looks like it comes from the Worker and each per-IP limit
  // (login codes, the client page) becomes one shared bucket for everyone.
  if (env.NODE_ENV === "production" && !env.PROXY_SHARED_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PROXY_SHARED_SECRET"],
      message:
        "required in production — without it per-IP rate limits key on the proxy, not the client",
    });
  }
  // A client link carries talent data and a PIN cookie: never over plain HTTP.
  if (
    env.NODE_ENV === "production" &&
    env.CLIENT_LINK_BASE_URL &&
    !env.CLIENT_LINK_BASE_URL.startsWith("https://")
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["CLIENT_LINK_BASE_URL"],
      message: "must be https in production",
    });
  }
  // Round 4 set 2 (§1.3): SIGNUP_REQUIRED can be answered as late as the end
  // of the code's TTL, and the hold must still give the sign-up screens their
  // full OTP_SIGNUP_HOLD_SECONDS from then without passing the cap from issue.
  const holdNeeds = env.OTP_TTL_SECONDS + env.OTP_SIGNUP_HOLD_SECONDS;
  if (env.OTP_SIGNUP_HOLD_MAX_SECONDS < holdNeeds) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["OTP_SIGNUP_HOLD_MAX_SECONDS"],
      message:
        `must be at least OTP_TTL_SECONDS + OTP_SIGNUP_HOLD_SECONDS ` +
        `(${env.OTP_TTL_SECONDS} + ${env.OTP_SIGNUP_HOLD_SECONDS} = ${holdNeeds}); ` +
        `got ${env.OTP_SIGNUP_HOLD_MAX_SECONDS}, so a code verified late in its ` +
        `lifetime would get less than OTP_SIGNUP_HOLD_SECONDS for the sign-up screens`,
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

export interface ClientLinkConfig {
  /** Origin of client links, no trailing slash. */
  readonly baseUrl: string;
}

/** Production default for CLIENT_LINK_BASE_URL (nothing is served on on-set.app yet). */
export const CLIENT_LINK_BASE_URL_PRODUCTION = "https://api.on-set.app";

export function defaultClientLinkBaseUrl(
  nodeEnv: Env["NODE_ENV"],
  port: number,
): string {
  return nodeEnv === "production"
    ? CLIENT_LINK_BASE_URL_PRODUCTION
    : `http://localhost:${port}`;
}

export function r2EndpointFor(accountId: string): string {
  return `https://${accountId}.r2.cloudflarestorage.com`;
}

/** The "Sign in with Apple" key that signs Apple token-endpoint calls. */
export interface AppleSignInKey {
  readonly teamId: string;
  readonly keyId: string;
  /** The .p8 file's PEM text. */
  readonly privateKey: string;
}

/** Round 4: Apple and Google sign-in. An empty list = not configured. */
export interface SocialAuthConfig {
  readonly appleClientIds: readonly string[];
  readonly googleClientIds: readonly string[];
  /** Sign in with Apple disconnect; null = not configured (revoke skipped). */
  readonly appleSignInKey: AppleSignInKey | null;
}

/** Talent profile phase (B4): READINESS_MATCH_CAP. */
export interface ReadinessConfig {
  /** Cap match scores for talent not ready for the role's tab. */
  readonly matchCap: boolean;
}

/** Update 5: ACCOUNT_DELETE_REQUIRE_REAUTH and ACCOUNT_ERASURE_ENABLED. */
export interface AccountDeletionConfig {
  /** The old unconfirmed DELETE /v1/me is refused. */
  readonly requireReauth: boolean;
  /** The erase job removes accounts past the restore window. */
  readonly erasureEnabled: boolean;
}

/** UX phase B7: GUARDIAN_MINORS. */
export interface GuardianMinorsConfig {
  /** Guardian accounts, their child profiles and roles for minors. */
  readonly enabled: boolean;
}

export interface DiditConfig {
  readonly environment: "disabled" | "sandbox" | "live";
  readonly apiKey?: string;
  readonly webhookSecret?: string;
  readonly workflowId?: string;
  readonly applicationId?: string;
}

export interface AppConfig {
  readonly didit?: DiditConfig;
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
  readonly clientLinks?: ClientLinkConfig;
  readonly socialAuth?: SocialAuthConfig;
  readonly readiness?: ReadinessConfig;
  /** UX phase B7. Optional for the same reason as `readiness`. */
  readonly guardianMinors?: GuardianMinorsConfig;
  /** Update 5. Optional for the same reason as `readiness`. */
  readonly accountDeletion?: AccountDeletionConfig;
  readonly auth: {
    readonly accessSecret: string;
    readonly refreshSecret: string;
    readonly accessTtl: string;
    readonly refreshTtl: string;
    readonly adminAccessTtl: string;
    readonly adminRefreshTtl: string;
  };
  readonly email: {
    readonly provider: "resend" | "log";
    readonly resendApiKey: string | undefined;
    /** RFC 5322 sender, e.g. `ON-SET <no-reply@on-set.app>`. */
    readonly from: string;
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
    readonly maxPerIpPerHour: number;
    readonly resendCooldownSeconds: number;
    /** After SIGNUP_REQUIRED the code lives at least this long from then… */
    readonly signupHoldSeconds: number;
    /** …but never longer than this from when it was issued. */
    readonly signupHoldMaxSeconds: number;
    readonly hmacSecret: string;
    readonly devFixedCode: string | undefined;
  };
  readonly emailStatus: {
    readonly maxPerHour: number;
    readonly maxPerIpPerHour: number;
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
    didit: {
      environment: env.DIDIT_ENVIRONMENT,
      apiKey: env.DIDIT_API_KEY,
      webhookSecret: env.DIDIT_WEBHOOK_SECRET,
      workflowId: env.DIDIT_WORKFLOW_ID,
      applicationId: env.DIDIT_APPLICATION_ID,
    },
    proxy: { sharedSecret: env.PROXY_SHARED_SECRET },
    build: { gitSha: env.GIT_SHA },
    clientLinks: {
      baseUrl: (
        env.CLIENT_LINK_BASE_URL ??
        defaultClientLinkBaseUrl(env.NODE_ENV, env.PORT)
      ).replace(/\/+$/, ""),
    },
    socialAuth: {
      appleClientIds: Object.freeze([...env.APPLE_CLIENT_IDS]),
      googleClientIds: Object.freeze([...env.GOOGLE_CLIENT_IDS]),
      appleSignInKey:
        env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY
          ? Object.freeze({
              teamId: env.APPLE_TEAM_ID,
              keyId: env.APPLE_KEY_ID,
              privateKey: env.APPLE_PRIVATE_KEY,
            })
          : null,
    },
    readiness: { matchCap: env.READINESS_MATCH_CAP === "on" },
    guardianMinors: { enabled: env.GUARDIAN_MINORS === "on" },
    accountDeletion: {
      requireReauth: env.ACCOUNT_DELETE_REQUIRE_REAUTH === "on",
      erasureEnabled: env.ACCOUNT_ERASURE_ENABLED === "on",
    },
    auth: {
      accessSecret: env.JWT_ACCESS_SECRET,
      refreshSecret: env.JWT_REFRESH_SECRET,
      accessTtl: env.JWT_ACCESS_TTL,
      refreshTtl: env.JWT_REFRESH_TTL,
      adminAccessTtl: env.JWT_ADMIN_ACCESS_TTL,
      adminRefreshTtl: env.JWT_ADMIN_REFRESH_TTL,
    },
    email: {
      provider: env.RESEND_API_KEY ? "resend" : "log",
      resendApiKey: env.RESEND_API_KEY,
      from: env.EMAIL_FROM,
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
      maxPerIpPerHour: env.OTP_MAX_PER_IP_PER_HOUR,
      resendCooldownSeconds: env.OTP_RESEND_COOLDOWN_SECONDS,
      signupHoldSeconds: env.OTP_SIGNUP_HOLD_SECONDS,
      signupHoldMaxSeconds: env.OTP_SIGNUP_HOLD_MAX_SECONDS,
      hmacSecret: env.OTP_HMAC_SECRET,
      devFixedCode:
        env.NODE_ENV === "production" ? undefined : env.OTP_DEV_FIXED_CODE,
    },
    emailStatus: {
      maxPerHour: env.EMAIL_STATUS_MAX_PER_HOUR,
      maxPerIpPerHour: env.EMAIL_STATUS_MAX_PER_IP_PER_HOUR,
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
