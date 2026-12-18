# Production environment checklist

Source of truth: `src/config/env.schema.ts` (the API refuses to boot when a
required value is missing or a secret still holds a placeholder). Set these
on the Render env group `onset-api`; `DATABASE_URL` and `REDIS_URL` come from
the blueprint (`render.yaml`).

| Variable | Required | Notes |
|---|---|---|
| `NODE_ENV` | yes | `production` (refused without `RESEND_API_KEY`: login codes would only be logged). |
| `PORT` | yes | `3000`; Render sets it from the blueprint. |
| `DATABASE_URL` | yes | Render Postgres internal URL. |
| `REDIS_URL` | yes | Render Key Value internal URL (`noeviction`). |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `OTP_HMAC_SECRET` | yes | ≥ 32 random chars each, three different values. `openssl rand -base64 48`. |
| `JWT_ACCESS_TTL` / `JWT_REFRESH_TTL` | no | Defaults `15m` / `30d`. |
| `JWT_ADMIN_ACCESS_TTL` / `JWT_ADMIN_REFRESH_TTL` | no | Defaults `10m` / `12h`. |
| `SUPPORT_CONTACT_EMAIL` | no | Shown to suspended users. |
| `RESEND_API_KEY` | yes | Resend API key with send access. Login codes go by email (2026-11-02). Create the sending domain `on-set.app` in the **EU (eu-west-1)** region and verify its SPF/DKIM DNS records before launch. |
| `EMAIL_FROM` | no | Default `ON-SET <no-reply@on-set.app>`; must be on the verified domain. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_BASE_URL` | yes | Cloudflare R2. Never `dev-placeholder` outside development. Enable object versioning on the bucket (see backup runbook). |
| `SENTRY_DSN` | recommended | Errors and traces. |
| `LOG_LEVEL` | no | `info`. |
| `OTP_TTL_SECONDS`, `OTP_MAX_PER_HOUR` | no | Defaults 300 / 5 (per email). |
| `OTP_MAX_PER_IP_PER_HOUR`, `OTP_RESEND_COOLDOWN_SECONDS` | no | Defaults 30 / 30. Codes and limits live in Postgres (`EmailOtp`, `AuthRateLimit`), not Redis. |
| `OTP_SIGNUP_HOLD_SECONDS`, `OTP_SIGNUP_HOLD_MAX_SECONDS` | no | Defaults 900 / 1800. After verify answers `SIGNUP_REQUIRED`, the code stays usable at least 15 min from then, never past 30 min from issue. The API refuses to boot unless MAX ≥ `OTP_TTL_SECONDS` + HOLD. |
| `EMAIL_STATUS_MAX_PER_HOUR`, `EMAIL_STATUS_MAX_PER_IP_PER_HOUR` | no | Defaults 10 / 30. `POST /v1/auth/email/status` limits, in their own `AuthRateLimit` buckets (`email-status:email:*`, `email-status:ip:*`). |
| `APPLE_CLIENT_IDS` | for Sign in with Apple | Comma-separated audiences, e.g. `app.on-set,app.on-set.dev`. Unset: `POST /v1/auth/apple` answers 503 `AUTH_PROVIDER_NOT_CONFIGURED`; the API still boots. See `docs/round-4/AUTH-CONTRACT.md` §7. |
| `GOOGLE_CLIENT_IDS` | for Google sign-in | Comma-separated audiences: the Web client ID (plus the iOS client ID if iOS tokens carry it). Unset: `POST /v1/auth/google` answers 503. |
| `PASSWORD_RESET_URL_BASE` | no | Default `https://on-set.app/reset-password`; the reset email links to `<base>?token=…`. No query string or fragment; https (or `onset://…`) in production. |
| `OTP_DEV_FIXED_CODE` | **must be empty** | A fixed code in production is an open door. |
| `CORS_ALLOWED_ORIGINS` | yes | The admin panel origin(s) on Vercel. |
| `SEED_ADMIN_PASSWORD` | **must be empty** | Admins are created with `pnpm admin:create`, twice (decision A-04). |
| `PRODUCER_PLAN_PRICE_EGP` | later | D3 (RevenueCat). |

## Cut-over order

1. Blueprint sync creates `onset-api`, `onset-db`, `onset-redis`; fill the env group.
2. First deploy runs `prisma migrate deploy` before boot (see `Dockerfile`).
3. `pnpm admin:create` twice from a Render shell (two named admins).
4. Point the admin panel (Vercel) at the API and add its origin to `CORS_ALLOWED_ORIGINS`.
5. Uptime check on `GET /v1/health/ready`.
6. Set the RevenueCat webhook URL + secret (D3) when that phase lands.

### Didit native mobile sessions

`POST /v1/verifications/identity/session` returns `sessionToken` alongside the
existing hosted `url`, with `Cache-Control: no-store`. Only the authenticated
talent's own session is returned. The token is derived from Didit's documented
hosted URL path (`/[language/]session/{session_token}`), so already pending
sessions work in the native SDK without a database migration. Treat the token
and URL as credentials; never log either or add them to verification listings.

Deploy this additive API contract before releasing the native mobile build.
Older mobile versions can continue using `url`. Approval remains driven by
signed webhooks and server-to-server decision reconciliation; a mobile SDK
completion callback is not proof of approval. The development configuration
remains sandbox and cannot grant a real verified badge.

### API request limits

The general API limit is per route and verified user: 120 reads or 60 writes
per minute. Anonymous requests use the trusted client IP. Public mutations
(including OTP and admin login) stay IP-scoped even when a bearer is supplied;
existing route-specific limits still override the general policy. Public
client-link trackers and their database submission limits are preserved.

A separate 300-request/10-second IP burst guard runs before JWT verification
across routes, so invalid tokens cannot bypass all abuse protection. The
account-aware guard runs after JWT verification and never derives identity
from an unverified token or a client-supplied user-ID header. The authenticated
Cloudflare proxy headers remain the source of the client IP.

These general counters are per Cloud Run instance, intended for coarse abuse
control, not a distributed quota. OTP email/IP counters and client-link
submission limits remain in Postgres. Do not disable protection by changing
NODE_ENV: the hosted development API intentionally uses production runtime
settings. A 429 returns `RATE_LIMITED`, `Retry-After`, and
`params.retryAfterSeconds`; it must not be cached. Clients should respect that
wait and must not automatically retry writes.
