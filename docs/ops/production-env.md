# Production environment checklist

Source of truth: `src/config/env.schema.ts` (the API refuses to boot when a
required value is missing or a secret still holds a placeholder). Set these
on the Render env group `onset-api`; `DATABASE_URL` and `REDIS_URL` come from
the blueprint (`render.yaml`).

| Variable | Required | Notes |
|---|---|---|
| `NODE_ENV` | yes | `production` (the SMS stub is refused here). |
| `PORT` | yes | `3000`; Render sets it from the blueprint. |
| `DATABASE_URL` | yes | Render Postgres internal URL. |
| `REDIS_URL` | yes | Render Key Value internal URL (`noeviction`). |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `OTP_HMAC_SECRET` | yes | ≥ 32 random chars each, three different values. `openssl rand -base64 48`. |
| `JWT_ACCESS_TTL` / `JWT_REFRESH_TTL` | no | Defaults `15m` / `30d`. |
| `JWT_ADMIN_ACCESS_TTL` / `JWT_ADMIN_REFRESH_TTL` | no | Defaults `10m` / `12h`. |
| `SUPPORT_CONTACT_EMAIL` | no | Shown to suspended users. |
| `SMS_PROVIDER` | yes | `twilio`. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | yes | From the Twilio console. |
| `TWILIO_MESSAGING_SERVICE_SID` or `SMS_FROM` | one of | Messaging Service wins. Egypt: register an alphanumeric sender ID (`ONSET`) with Twilio before launch; lead time is weeks. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_BASE_URL` | yes | Cloudflare R2. Never `dev-placeholder` outside development. Enable object versioning on the bucket (see backup runbook). |
| `SENTRY_DSN` | recommended | Errors and traces. |
| `LOG_LEVEL` | no | `info`. |
| `OTP_TTL_SECONDS`, `OTP_MAX_PER_HOUR` | no | Defaults 300 / 5. |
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
