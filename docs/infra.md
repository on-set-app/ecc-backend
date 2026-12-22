# Infrastructure and deploy

ON-SET's backend runs the way Souvie's does: OpenTofu in `infra/`, Cloud Run in
`europe-west3` (min 0, max 3), Workload Identity Federation for GitHub Actions,
Supabase Postgres, Cloudflare R2, Resend, Sentry. This file is the runbook: what the
code creates, how to bootstrap and apply it, which backend changes the deploy needs,
and what it costs.

Nothing here has been applied. Every cloud change goes through `tofu apply` by a person.

## What the code creates

| Where | Resource | Notes |
|---|---|---|
| GCP `on-set-prod` | APIs, Artifact Registry `on-set` (keeps 10 images) | `infra/modules/gcp/main.tf` |
| | Cloud Run service `api` (1 vCPU, 512 MiB, concurrency 40, timeout 300 s, min 0 / max 3, request-based CPU) | Image, env and secrets are rolled out by `deploy.yml`, ignored by OpenTofu |
| | Service accounts `api-runtime`, `ci-deployer`, `ci-drift-reader`, `scheduler-invoker` | |
| | WIF pool `github` / provider `github-oidc`, limited to `on-set-app/ecc-backend`, `main` only | |
| | Secret Manager: 13 secret **names** (values set by hand, below) | Never values: state stays secret-free |
| | Cloud Scheduler: 8 jobs `cron-<name>` → `POST <run.app>/v1/internal/cron/<name>` with an OIDC token | Created **paused** (`cron_jobs_paused`) until the API serves those routes |
| | Uptime checks + email alerts: `api.on-set.app/v1/health/ready`, `admin.on-set.app/login`; alert on any failed cron job | `monitoring.tf` |
| | Budget $20/month with 25 % / 100 % / forecast alerts | |
| Cloudflare `on-set.app` | R2 `on-set-media-prod` (public at `media.on-set.app`, CORS for admin), R2 `on-set-backups-prod` (35-day expiry) | Location hint `weur`, no EU jurisdiction (see backend change 6) |
| | WAF rule: `media.on-set.app` refuses `/private/*` | Identity documents stay presigned-only. The `*/tape/*` clause went with self-tape; apply that change only after the deploy that purged the tapes (docs/round-4/SIMPLIFICATION.md) |
| | Zone settings: SSL strict, always HTTPS, TLS ≥ 1.2 | |
| | DMARC, `support@` → founders' Gmail; Resend DKIM/SPF records once `resend_dkim_public_key` is set | `email.tf` |
| Sentry org `on-set-fq` (EU) | Projects `api`, `mobile`, `admin` + Souvie's two alerts | |
| Worker `on-set-api-proxy` | `api.on-set.app` → Cloud Run | `infra/workers/api-proxy`, deployed by `deploy.yml` |
| Worker `on-set-invite-links` | `on-set.app/i/*` invite page + the two `.well-known` app-link files | `infra/workers/invite-links`, deployed by `deploy.yml`; owner steps in `docs/referral/LINKS.md` |

Why a Worker in front of the API: Cloud Run domain mappings are not available in
`europe-west3`, and a Google HTTPS load balancer is ~$18/month before traffic. A 30-line
Worker gives `api.on-set.app` for free (Workers free plan: 100k requests/day, shared with
Souvie's Workers on this account; $5/month Workers Paid above that). Cloud Scheduler
calls the `run.app` URL directly; the Worker returns 404 for `/v1/internal/*`.

### Cron jobs

Schedules are the constants in `src` (UTC). Keep both in step.

| Job | Schedule | Was |
|---|---|---|
| `shoot-reminder` | `5 * * * *` | `SHOOT_REMINDER_CRON` |
| `shoot-day` | `10 * * * *` | `SHOOT_DAY_CRON` |
| `rating-reminder` | `15 * * * *` | `RATING_REMINDER_CRON` |
| `verification-retention` | `20 * * * *` | `VERIFICATION_RETENTION_CRON` |
| `producer-verification-expiry` | `25 * * * *` | `PRODUCER_VERIFICATION_EXPIRY_CRON` (new in round 4 set 2; needs `tofu apply`) |
| `project-apply-deadline` | `35 * * * *` | `PROJECT_DEADLINE_CRON` |
| `saved-role-deadline` | `50 * * * *` | `SAVED_ROLE_DEADLINE_CRON` |
| `booking-auto-complete` | `0 3 * * *` | `BOOKING_AUTO_COMPLETE_CRON` |
| `auth-rate-limit-sweep` | `55 * * * *` | `AUTH_RATE_LIMIT_SWEEP_CRON` (new in round 4 set 2; needs `tofu apply`) |

(`grep -rn "@Cron" src` finds 8 decorated handlers; the 9th match is the doc comment in
`cron-lock.service.ts`.)

`tape-retention` (`0 4 * * *`) went with self-tape. Its `tofu apply` goes out with the WAF
change, after the deploy that purged the tapes; until then, pause `cron-tape-retention` so
it does not call the removed route (docs/round-4/SIMPLIFICATION.md, "Deploy order").

## Bootstrap and apply (in order)

Local secrets live in `~/.config/on-set/secrets.env` (mode 600), never in git, as Souvie's do.

1. **GCP project and state bucket** (by hand, as Souvie):
   ```sh
   gcloud config configurations create on-set && gcloud config set account mariosobhy0123@gmail.com
   gcloud projects create on-set-prod --name "ON-SET prod"
   gcloud config set project on-set-prod
   gcloud billing projects link on-set-prod --billing-account 014559-04B78C-0C7C9D
   gcloud services enable serviceusage.googleapis.com cloudresourcemanager.googleapis.com storage.googleapis.com billingbudgets.googleapis.com
   gcloud storage buckets create gs://on-set-prod-tfstate --location europe-west3 \
     --uniform-bucket-level-access --public-access-prevention
   gcloud storage buckets update gs://on-set-prod-tfstate --versioning
   gcloud auth application-default login
   gcloud auth application-default set-quota-project on-set-prod
   ```
2. **Cloudflare** (dashboard): on `on-set.app`, enable Email Routing and add `admin@` →
   founders' Gmail (the destination is already verified from souvie.app). Create an API
   token for OpenTofu: Zone `on-set.app` → DNS Edit, Zone Settings Edit, Zone WAF Edit,
   Email Routing Rules Edit; Account → Workers R2 Storage Edit. Put it in
   `~/.config/on-set/secrets.env` as `CLOUDFLARE_API_TOKEN`.
3. **Sentry** (dashboard, EU region): create org `on-set-fq` (done 2026-11-02; the slug `on-set` was taken) and team `on-set` (a separate
   org keeps Souvie's free quota separate). Org auth token with `project:write`,
   `alerts:write`, `team:read`, `org:read` → `SENTRY_AUTH_TOKEN`.
4. **First apply** (jobs paused, Resend records skipped):
   ```sh
   cd infra/envs/prod
   set -a; . ~/.config/on-set/secrets.env; set +a
   tofu init && tofu plan -out tfplan && tofu apply tfplan
   tofu output    # workload_identity_provider, api_run_url, scheduler_invoker_service_account
   ```
5. **Accounts that are not in OpenTofu** (as with Souvie):
   - **Supabase**: project `on-set-prod` in the Souvie org, region `eu-central-1`
     (Frankfurt, next to Cloud Run). Note the transaction pooler (`:6543`) and session
     pooler (`:5432`) URLs.
   - **R2 API token**: Object Read & Write, scoped to `on-set-media-prod`.
   - **Resend**: Resend's free plan allows one domain per team and souvie.app already
     uses it, so create a second team "ON-SET" (free, 3,000 emails/month) and add
     `on-set.app` in the EU region. Copy the DKIM `p=` value, then
     `tofu apply -var resend_dkim_public_key=...` (or set it in a `prod.auto.tfvars`
     that is committed: it is public DNS).
6. **Secret values** (stdin, never printed; one `versions add` per secret):
   ```sh
   add() { printf %s "$2" | gcloud secrets versions add "$1" --project on-set-prod --data-file=- >/dev/null && echo "set $1"; }
   add database-url        "postgresql://postgres.<ref>:<pw-urlencoded>@aws-1-eu-central-1.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=5"
   add database-url-direct "postgresql://postgres.<ref>:<pw-urlencoded>@aws-1-eu-central-1.pooler.supabase.com:5432/postgres"
   add jwt-access-secret   "$(openssl rand -base64 48)"
   add jwt-refresh-secret  "$(openssl rand -base64 48)"
   add otp-hmac-secret     "$(openssl rand -base64 48)"
   add r2-access-key-id    "<from the R2 token>"
   add r2-secret-access-key "<from the R2 token>"
   add sentry-dsn-api      "$(cd infra/envs/prod && tofu output -json sentry_dsns | jq -r .api)"
   add resend-api-key      "<Resend ON-SET team key, sending access, domain on-set.app>"
   PROXY=$(openssl rand -hex 32); add proxy-shared-secret "$PROXY"
   ```
   Every secret `deploy.yml` maps must have a version before the first deploy.
7. **GitHub** (`on-set-app/ecc-backend` → Settings):
   - Variables: `GCP_WIF_PROVIDER` (= `tofu output -raw workload_identity_provider`),
     `API_RUN_URL` (= `tofu output -raw api_run_url`). Login is email + OTP, so no SMS
     provider or Twilio secrets (decided 2026-11-02). No Redis either: OTP, lockout and
     rate limits live in Postgres or in memory.
   - Secrets: `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit on the account, Workers Routes
     Edit + DNS Edit on `on-set.app`), and for the drift check read-only
     `CLOUDFLARE_API_TOKEN_READ` and `SENTRY_AUTH_TOKEN_READ`.
8. **Proxy Worker secret**, once (the first `deploy.yml` run creates the Worker; it answers
   503 until this is set):
   ```sh
   cd infra/workers/api-proxy
   printf %s "$PROXY" | npx wrangler@4.153.0 secret put PROXY_SECRET
   ```
9. **Merge `feat/infra` to `main`.** `deploy.yml` runs CI, builds the image, runs
   `prisma migrate deploy` as the `migrate` Cloud Run job, rolls out a no-traffic revision,
   health-gates `/v1/health/ready`, then moves traffic; the `proxy` job deploys the Worker.
   Then `pnpm admin:create` twice against production (from a laptop with the session-pooler
   URL as `DATABASE_URL`).
10. **After the cron endpoints ship** (backend change 1): `tofu apply -var cron_jobs_paused=false`
    (then make it the default in `variables.tf`). Test one by hand:
    `gcloud scheduler jobs run cron-shoot-reminder --location europe-west3`.
11. **Admin** and **mobile**: see "Admin hosting" below; the mobile app's API base URL
    becomes `https://api.on-set.app/v1`.

`render.yaml` and `docs/ops/production-env.md` describe the old Render plan; retire them
when this lands.

Who applies: the person running `tofu apply` needs Owner on `on-set-prod` and Billing
Account Administrator on the billing account (budget, drift reader's billing viewer).

**Deferred table drop.** `deploy.yml` migrates before the traffic switch, so a release never
drops a table the previous revision reads: drop it one release after the last revision that reads
it. `TalentUnavailableDay` (Calendar, removed in round 4 set 2) was kept through the set-2 and
set-3 releases and is dropped by `20261217100000_drop_talent_unavailable_day`, since the revision
in production (main f09b6bd, 2026-12-17) no longer reads it.

## Backend changes the deploy needs (not made here)

1. **Cron → HTTP.** Add `POST /v1/internal/cron/:name` (`@Public()`, its own `@RoleScope`)
   that verifies the Google OIDC token: `google-auth-library`'s
   `OAuth2Client.verifyIdToken({ idToken, audience: CRON_OIDC_AUDIENCE })`, then
   `payload.email === CRON_INVOKER_EMAIL && payload.email_verified`. Map `:name` to the
   8 sweep methods (names in the table above), `await` the sweep, return `{ ran }`. Keep the
   `CronLockService` wrapper (Scheduler is at-least-once). Stop registering
   `ScheduleModule.forRoot()` in production (e.g. `CRON_MODE=http|in-process`, default
   `in-process` for local dev) so a warm instance does not also fire the old timers.
2. **Finish work inside the request.** Cloud Run gives CPU only while a request is open.
   The 22 `this.events.emit(...)` calls fire async `@OnEvent` listeners (notifications,
   push, system messages) that keep running after the response, and get frozen or lost.
   Change them to `await this.events.emitAsync(...)` (listeners already catch their own
   errors; check each does). The same applies to sweeps that emit events
   (`schedule.service.ts`). If push latency on the request path ever matters, move the
   push send to Cloud Tasks (1M operations/month free); no worker needed.
3. **New env vars** in `env.schema.ts`: `PROXY_SHARED_SECRET` (≥ 32), `CRON_INVOKER_EMAIL`,
   `CRON_OIDC_AUDIENCE`, `RESEND_API_KEY`, `EMAIL_FROM`; an email OTP sender (Resend) for
   the email + OTP login, after which the "stub SMS refused in production" rule should only
   apply when phone OTP is enabled. Change the `SUPPORT_CONTACT_EMAIL` default from
   `support@onset.app` to `support@on-set.app` (deploy sets it either way).
4. **Client IP / trust proxy.** Requests arrive through the Worker, so `req.ip` is a
   Cloudflare address. Add a middleware: when `x-onset-proxy-secret` matches
   `PROXY_SHARED_SECRET` (`timingSafeEqual`), the client IP is `x-onset-client-ip`; use it in
   the throttler (`ThrottlerGuard.getTracker`) and audit rows. Otherwise keep
   `trust proxy 1` (direct `run.app` hits: Google's front end appends the real IP). Optional
   hardening: refuse requests without the header except `/v1/health/*` and
   `/v1/internal/*`. Update the "Behind Render's proxy" comment in `main.ts`.
5. **Health.** `/v1/health/live` and `/ready` already exist (startup probe uses `live`,
   deploy gate and uptime use `ready`). Add `sha: process.env.GIT_SHA` to `live` so the
   gate can also check the right build is answering, as Souvie does.
6. **R2.** The endpoint is hard-coded to `https://<account>.r2.cloudflarestorage.com`, which
   is why the buckets are not EU-jurisdiction. If EU jurisdiction is wanted, add
   `R2_ENDPOINT`. Later, move `private/identity/*` to a second bucket
   with no public domain (`R2_PRIVATE_BUCKET`) and drop the WAF rule.
7. **Database.** Runtime uses the transaction pooler (`pgbouncer=true`), migrations the
   session pooler (deploy maps `database-url-direct` into the migrate job). No schema change
   needed; adding `directUrl = env("DIRECT_URL")` to `schema.prisma` is optional. The
   Dockerfile's `prisma migrate deploy && node dist/main.js` CMD is overridden by deploy
   (`--command node --args dist/main.js`); simplify the CMD when convenient.
8. **Drop `bullmq`** from `package.json` (nothing imports it; see below).
9. **Logging and shutdown.** Map pino levels to Cloud Logging `severity`
   (`formatters.level: (label) => ({ severity: label.toUpperCase() })`), and call
   `Sentry.close(2000)` on shutdown (Cloud Run sends SIGTERM with 10 s grace).

## Supabase: the database only

The API uses the Supabase project as plain Postgres, connected as the role that owns every
table. Nothing of ours uses Supabase's Data API (REST, GraphQL), its anon or publishable key,
Auth, Storage or Realtime. Since migration `20261222200000_supabase_lockdown`:

- every table in `public` has row level security on, with no policies, so only the owner
  reads or writes it;
- the Data API's `anon` and `authenticated` roles have no rights in `public`, now or on what
  the owner creates there later;
- a new model's migration must turn row level security on for its table
  (`ALTER TABLE "NewModel" ENABLE ROW LEVEL SECURITY;`), or
  `test/integration/database-lockdown.spec.ts` fails in CI.

The Data API can also be turned off in the Supabase dashboard (Project Settings → Data API);
nothing here needs it.

## BullMQ and Redis

**BullMQ: drop it.** It is in `package.json` but nothing in `src` creates a queue, worker
or processor (`grep -rn "bullmq\|@Processor\|new Queue\|new Worker" src` is empty). The
real background work is (a) the 8 sweeps, now Cloud Scheduler, and (b) in-process event
listeners, which change 2 fixes. Compared with the alternatives:

| Option | Monthly cost | Verdict |
|---|---|---|
| Inline (`await emitAsync`) + Cloud Scheduler | ~$0.50 (8 jobs, 3 free per billing account) | **Recommended** |
| Cloud Tasks for push sends | $0 (1M ops free) | Only if request latency needs it |
| Worker service, min 1, CPU always on (1 vCPU, 512 MiB, europe-west3) | ≈ $60–70 (≈ $35 at 0.5 vCPU), plus BullMQ's idle Redis polling: ~100–300k commands/day per queue, $6–18 on Upstash pay-as-you-go | Not justified at this scale |

**Superseded 2026-11-02: no Redis at all; the analysis below is kept for the record.** **Redis: keep it for TestFlight on Upstash, remove it later.** What uses it today:
OTP codes and per-number limits (`otp.service.ts`), admin login lockout, the throttler's
storage (one `EVAL` per request), `CacheService` (principal status, unread counts: a
`GET` on most authenticated requests), cron locks, and `/v1/health/ready`.

- Volume: ~2–3 commands per API request, plus ~30k/month from uptime checks and locks.
  TestFlight (≈ 50 testers × 200 requests/day ≈ 300k requests/month) ≈ 0.8M commands.
  Light load (≈ 1.5M requests/month) ≈ 4.5M commands.
- Upstash (AWS eu-central-1, same city as Cloud Run and Supabase): free to 500k
  commands/month, then $0.20 per 100k → TestFlight ≈ $1/month, light load ≈ $8; switch to
  the fixed 250 MB plan ($10/month, no per-command charge) above ~5M. Check current
  pricing when signing up.
- Alternatives: Redis Cloud free (30 MB) is fine on size but has no Frankfurt-GCP
  guarantee and no paid step under ~$7; Memorystore starts at ~$35/month and needs VPC
  egress. Neither beats Upstash here.
- Removing Redis entirely (about a day of backend work): OTP codes, per-number limits
  and admin lockout → Postgres tables with `expires_at`; throttler → in-memory storage
  (limits become per instance, at most 3×, acceptable for abuse control); cache →
  in-process with a short TTL or nothing; cron locks → `pg_try_advisory_lock`. That
  removes a vendor, a secret and a hard dependency of `/ready`. Worth doing once
  TestFlight is out; not a blocker.

## Admin hosting

**Cloudflare Workers via OpenNext, like Souvie's `join.souvie.app`.** `ecc-admin` is
Next 16 with no middleware and no route handlers (it only calls the API), so it runs on the
Workers free plan at $0, on the same account, with `admin.on-set.app` as a Worker custom
domain (wrangler creates the DNS record). Cloud Run would add a second service, cold
starts and a domain problem (same as the API) for no benefit. Cookies are fine:
`admin.on-set.app` and `api.on-set.app` are same-site.

In `on-set-app/ecc-admin` (not changed here): add `@opennextjs/cloudflare` and `wrangler`
(Souvie pins 1.20.13 / 4.153.0), `open-next.config.ts`
(`export default defineCloudflareConfig({})`), a `deploy` script
`opennextjs-cloudflare build && opennextjs-cloudflare deploy`, and `wrangler.jsonc`:

```jsonc
{
  "name": "on-set-admin",
  "main": ".open-next/worker.js",
  "compatibility_date": "2026-10-01",
  "compatibility_flags": ["nodejs_compat", "global_fetch_strictly_public"],
  "assets": { "directory": ".open-next/assets", "binding": "ASSETS" },
  "routes": [{ "pattern": "admin.on-set.app", "custom_domain": true }],
  "observability": { "enabled": true }
}
```

Its deploy workflow builds with `NEXT_PUBLIC_ONSET_API_BASE_URL=https://api.on-set.app/v1`
(Souvie's `web` job in `.github/workflows/deploy.yml` is the template) and needs the same
`CLOUDFLARE_API_TOKEN` secret. The uptime check on `admin.on-set.app/login` is already in
`monitoring.tf`. Put Cloudflare Access (free to 50 users) in front of `admin.on-set.app`
if you want a second gate before the admin login.

## Monthly cost

Assumptions: europe-west3 (Cloud Run tier 2 prices), request-based CPU, Souvie already
on the same billing account and Cloudflare account. "Light load" ≈ 500 daily users,
≈ 1.5M API requests/month, ≈ 50 GB of media.

| Item | Idle | Light load |
|---|---|---|
| Cloud Run (free: 180k vCPU-s, 360k GiB-s, 2M requests) | $0 | $0–5 |
| Artifact Registry (~2.5 GB of images, 0.5 GB free) | $0.20 | $0.20 |
| Secret Manager (13 secrets) | ~$0.50 | ~$0.50 |
| Cloud Scheduler (8 jobs) | $0.50 | $0.50 |
| Monitoring, logging, egress | $0 | ~$1 |
| Upstash Redis | not used | not used |
| R2 (10 GB free, no egress fees) | $0 | ~$0.60 |
| Workers (api proxy + admin) | $0 | $0 (or $5 Workers Paid past 100k requests/day) |
| Supabase | $0 on Free | $25 Pro (see below) |
| Sentry Developer, Resend Free | $0 | $0 |
| **Total** | **≈ $1–2** | **≈ $10–15, or ≈ $35–40 with Supabase Pro** |

Supabase Free pauses after a week without traffic (the uptime check prevents that) and has
no backups. Move to Pro ($25/month for the org, includes $10 compute credit; a second
Micro project adds ~$10) before real users, or add a nightly `pg_dump` to
`on-set-backups-prod` from GitHub Actions as Souvie's `nightly.yml` does.
