# Backend Architecture — Egyptian Casting Platform

**Status:** Accepted
**Date:** 2026-04-18
**Scope:** MVP Phase 0–5 backend on NestJS + PostgreSQL + Prisma + Redis + BullMQ + Cloudflare R2.
**Authoring principle:** decisive, opinionated, long-term-maintainable. No coin-flips left open.

This doc is a collection of ADRs. An implementer should be able to scaffold the system by reading top-to-bottom without making additional architectural choices.

---

## ADR-001: Repository Layout (pnpm workspaces monorepo)

### Decision

```
egyptian-casting-platform/
├── apps/
│   ├── api/                          # NestJS backend (this doc's subject)
│   │   ├── prisma/
│   │   │   ├── schema.prisma
│   │   │   ├── migrations/
│   │   │   └── seed/
│   │   │       ├── index.ts
│   │   │       ├── taxonomy.egypt.ts      # governorates, cities, dialects
│   │   │       └── fixtures.dev.ts
│   │   ├── src/
│   │   │   ├── main.ts                    # bootstrap, helmet, cors, pino
│   │   │   ├── app.module.ts              # composition root only
│   │   │   ├── config/                    # ADR-009
│   │   │   │   ├── config.module.ts
│   │   │   │   ├── env.schema.ts          # Zod
│   │   │   │   └── config.types.ts
│   │   │   ├── common/                    # cross-cutting, framework-level
│   │   │   │   ├── errors/                # AppError, domain error classes
│   │   │   │   ├── filters/               # GlobalExceptionFilter
│   │   │   │   ├── interceptors/          # RequestIdInterceptor, LoggingInterceptor
│   │   │   │   ├── pipes/                 # ZodValidationPipe
│   │   │   │   ├── decorators/            # @CurrentUser, @Roles, @Public
│   │   │   │   ├── guards/                # JwtAuthGuard, RolesGuard
│   │   │   │   ├── pagination/            # CursorPaginator
│   │   │   │   └── utils/
│   │   │   ├── infra/                     # shared infra modules
│   │   │   │   ├── prisma/
│   │   │   │   │   ├── prisma.module.ts
│   │   │   │   │   └── prisma.service.ts
│   │   │   │   ├── redis/
│   │   │   │   │   ├── redis.module.ts
│   │   │   │   │   └── redis.service.ts
│   │   │   │   ├── queue/                 # BullMQ registration
│   │   │   │   │   └── queue.module.ts
│   │   │   │   ├── logger/                # nestjs-pino wiring
│   │   │   │   ├── events/                # in-process event bus
│   │   │   │   │   └── event-bus.module.ts
│   │   │   │   └── media/                 # R2 signer
│   │   │   │       ├── media.module.ts
│   │   │   │       └── r2.service.ts
│   │   │   ├── modules/                   # feature modules (ADR-003)
│   │   │   │   ├── auth/
│   │   │   │   ├── users/
│   │   │   │   ├── talent/
│   │   │   │   ├── producer/
│   │   │   │   ├── projects/              # Phase 2
│   │   │   │   ├── applications/          # Phase 3
│   │   │   │   ├── shortlists/            # Phase 3
│   │   │   │   ├── messaging/             # Phase 4
│   │   │   │   ├── bookings/              # Phase 4
│   │   │   │   ├── ratings/               # Phase 4
│   │   │   │   ├── verifications/         # Phase 5
│   │   │   │   ├── reports/               # Phase 5
│   │   │   │   ├── notifications/
│   │   │   │   ├── admin/
│   │   │   │   └── health/
│   │   │   └── jobs/                      # BullMQ processors (ADR-013)
│   │   │       ├── otp/
│   │   │       ├── media/
│   │   │       ├── completeness/
│   │   │       └── notifications/
│   │   ├── test/
│   │   │   ├── integration/               # in-process app + real DB/Redis
│   │   │   ├── fixtures/                  # factories
│   │   │   ├── helpers/
│   │   │   └── jest-integration.config.cjs
│   │   ├── Dockerfile
│   │   ├── nest-cli.json
│   │   ├── tsconfig.json
│   │   └── package.json
│   └── mobile/                       # Expo (out of this doc's scope)
├── packages/
│   ├── shared/                       # types + Zod schemas shared with Expo
│   │   ├── src/
│   │   │   ├── dto/                  # Zod schemas = single source of truth
│   │   │   ├── enums/                # mirror Prisma enums (no @prisma/client in mobile)
│   │   │   ├── errors/               # error codes enum + types
│   │   │   ├── matching/
│   │   │   │   └── weights.ts
│   │   │   ├── taxonomy/             # governorates, skills vocabulary
│   │   │   └── index.ts
│   │   ├── tsconfig.json
│   │   └── package.json
│   ├── eslint-config/
│   └── tsconfig/                     # shared tsconfig bases
├── docker-compose.yml                # postgres + redis for local dev
├── .env.example
├── pnpm-workspace.yaml
├── package.json
├── turbo.json                        # optional build orchestration
└── docs/
```

### Rationale
- **`apps/api` + `apps/mobile`** — clean separation of deployables; mobile can import from `packages/shared` without pulling Nest or Prisma.
- **`packages/shared`** — Zod DTOs + enum mirrors live here so the Expo app gets compile-time type safety identical to the server. No DB client leaks (Expo must never see `@prisma/client`).
- **`apps/api/src/modules/*`** — one directory per bounded context; composition root (`app.module.ts`) is just imports.
- **`apps/api/src/infra/*`** — shared technical concerns (Prisma, Redis, R2, queues, logger, event bus). Keeping them out of `modules/` makes the bounded-context intent obvious.
- **`apps/api/src/jobs/*`** — BullMQ processors live outside `modules/` because a queue consumer is an application entrypoint, not a feature module.
- **Turbo optional** — pnpm workspaces alone are enough at this size; add Turbo only when `test`+`build` matrix justifies it.

---

## ADR-002: Architectural Pattern — Modular Layered (Controller → Service → Repository) per Feature

### Decision
Adopt **module-per-feature with a strict three-layer interior**: Controller → Service → Repository. Prisma access is encapsulated in repositories; services never import `PrismaService` directly except in narrowly-scoped transactional services (see ADR-004).

### Rationale
- **Why not hexagonal/clean?** Over-engineered for a solo/small team on a CRUD-heavy marketplace. Ports & adapters add indirection that pays off only when you expect multiple primary/secondary adapters — you don't.
- **Why not "fat services with Prisma"?** Because the matching engine, visibility projections, and search-audit concerns need to be unit-testable without spinning Postgres. A repository seam buys you that.
- **Why module-per-feature?** Aligns with the domain (Talent, Producer, Projects, Applications), keeps blast radius small when features evolve, enables lazy loading later.

### Layer contract
| Layer | Responsibility | May call |
|---|---|---|
| Controller | HTTP binding, DTO validation (via Zod pipe), RBAC | Service |
| Service | Business logic, orchestration, authorization rules, event emission | Repositories, other services (via DI), EventBus |
| Repository | Prisma queries + mapping Prisma models → domain types | PrismaService |
| Domain types | Plain TS types/interfaces exposed to services & shared DTOs | — |

**Controllers never touch Prisma. Services never touch `request`/`response`. Repositories never throw HTTP exceptions.**

---

## ADR-003: NestJS Module Boundaries

### Phase 0 modules
- `ConfigModule` (global) — env loading + Zod validation.
- `LoggerModule` (global) — `nestjs-pino` with redaction for secrets.
- `PrismaModule` (global) — exposes `PrismaService`.
- `RedisModule` (global) — single ioredis client.
- `EventBusModule` (global) — wraps Nest's `EventEmitter2`.
- `QueueModule` (global) — BullMQ registrar.
- `MediaModule` — R2 signer + upload-URL endpoint.
- `HealthModule` — `@nestjs/terminus` with Postgres + Redis indicators.

### Phase 1 modules
- `AuthModule` — OTP flow, JWT access/refresh, `JwtAuthGuard`, `RolesGuard`.
- `UsersModule` — `User` CRUD, `GET /me`, `PATCH /me`, `DELETE /me` (PDPL soft-delete).
- `TalentModule` — `TalentProfile` CRUD, privacy controls, blocking, public projection, completeness.
- `ProducerModule` — `ProducerProfile` CRUD.

### Phase 2–5 modules (scaffolded lazily as each phase opens)
`ProjectsModule`, `ApplicationsModule`, `ShortlistsModule`, `MessagingModule`, `BookingsModule`, `RatingsModule`, `VerificationsModule`, `ReportsModule`, `NotificationsModule`, `AdminModule`.

### Inter-module communication
- **Direct DI for synchronous reads** (e.g., `ApplicationsService` needs `TalentRepository.findById` — direct inject).
- **EventBus (in-process `EventEmitter2`) for side effects** (e.g., `profile.updated` → completeness recompute job enqueued; `booking.accepted` → notification job).
- **Never call another module's controller or repository from outside its module.** Services are the only cross-module contact point.

Events use dotted names and typed payloads:
```ts
// packages/shared/src/events/index.ts
export const Events = {
  ProfileUpdated: 'profile.updated',
  ProjectSubmitted: 'project.submitted',
  ApplicationSubmitted: 'application.submitted',
  BookingAccepted: 'booking.accepted',
  MessageCreated: 'message.created',
} as const;
```

**Rationale:** async decoupling for side effects (completeness recompute, notifications, audit logs) without introducing Kafka/RabbitMQ at MVP scale. When a handler needs durability (send SMS), the handler enqueues a BullMQ job — events stay cheap and in-memory.

---

## ADR-004: Prisma Integration — Global `PrismaService` + Per-Feature Repositories + Transactional Services

### Decision
1. One **global `PrismaService`** (extends `PrismaClient`, handles `$connect`/`$disconnect` via Nest lifecycle).
2. Every feature module has a **`*Repository`** class that injects `PrismaService`. Services inject repositories, not Prisma.
3. Multi-entity writes use a **transactional service method** that calls `prismaService.$transaction(async (tx) => { ... })` and passes `tx` into repository methods that accept an optional `PrismaTransactionClient`.

### Why not unit-of-work?
UoW in TS is cumbersome; Prisma's interactive transactions are already the pragmatic pattern. Repositories accept an optional `tx` parameter — that's the entire pattern.

### Repository signature convention
```ts
// apps/api/src/modules/talent/talent.repository.ts
type Tx = Prisma.TransactionClient | PrismaService;

@Injectable()
export class TalentRepository {
  constructor(private readonly prisma: PrismaService) {}

  findById(id: string, tx: Tx = this.prisma) {
    return tx.talentProfile.findUnique({ where: { id } });
  }

  create(data: Prisma.TalentProfileCreateInput, tx: Tx = this.prisma) {
    return tx.talentProfile.create({ data });
  }
}
```

### Example — profile creation transaction
```ts
// modules/talent/talent.service.ts
async createTalentProfile(userId: string, input: CreateTalentInput) {
  return this.prisma.$transaction(async (tx) => {
    const user = await this.usersRepo.updateRole(userId, 'TALENT', tx);
    const profile = await this.talentRepo.create({ ...input, userId }, tx);
    if (input.primaryPhotoKey) {
      await this.mediaRepo.create({ talentId: profile.id, key: input.primaryPhotoKey, isPrimary: true }, tx);
    }
    return profile;
  }).then((profile) => {
    this.eventBus.emit(Events.ProfileUpdated, { talentId: profile.id });
    return profile;
  });
}
```

**Key rule:** emit events **after** the transaction commits, never inside the `$transaction` block (events triggering jobs mid-tx risk acting on uncommitted data).

---

## ADR-005: DTOs + Validation — Zod via `nestjs-zod`, Shared in `packages/shared`

### Decision
- **Zod** for all request/response schemas.
- Schemas live in `packages/shared/src/dto/*.ts` — imported by both the NestJS API and the Expo app.
- Use `nestjs-zod`'s `ZodValidationPipe` globally.
- **Prisma models never leak to the wire.** Every repository returns domain types; services map to DTOs before responding. Use a dedicated `*.mapper.ts` per module.

### Rationale
- **class-validator is rejected** because the mobile client cannot reuse class-based decorators without also pulling `reflect-metadata` and keeping TS `experimentalDecorators` on — an Expo-hostile combination.
- Zod is runtime-safe, tree-shakeable for mobile, and gives us `z.infer<T>` for free. Single source of truth.

### DTO shape convention
```ts
// packages/shared/src/dto/talent.ts
import { z } from 'zod';

export const CreateTalentProfileInput = z.object({
  displayName: z.string().min(2).max(80),
  dob: z.string().datetime(),                       // ISO
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']),
  city: z.string(),
  governorate: z.string(),
  categories: z.array(z.enum(TalentCategoryValues)).min(1).max(4),
  heightCm: z.number().int().min(100).max(230).optional(),
  languages: z.array(z.string()).default([]),
  dialects: z.array(z.enum(DialectValues)).default([]),
  skills: z.array(z.string()).max(30).default([]),
  openToTravel: z.boolean().default(false),
});
export type CreateTalentProfileInput = z.infer<typeof CreateTalentProfileInput>;

export const TalentPublicView = z.object({
  id: z.string(),
  displayName: z.string(),
  primaryPhotoUrl: z.string().url().nullable(),
  // ... explicit allowlist; NEVER spread from Prisma model
});
export type TalentPublicView = z.infer<typeof TalentPublicView>;
```

### Mapper convention
```ts
// modules/talent/talent.mapper.ts
export const toTalentPublicView = (p: TalentProfileWithMedia, viewer: Viewer): TalentPublicView => ({
  id: p.id,
  displayName: p.displayName,
  primaryPhotoUrl: p.mediaAssets.find(m => m.isPrimary)?.url ?? null,
  city: p.locationPrecision === 'CITY' ? p.city : null,
  governorate: p.governorate,
  age: p.hideAge ? bucketAge(p.dob) : computeAge(p.dob),
  // explicit field-by-field; no `...p`
});
```

**Rule:** no `...p` spreads in mappers. Every field is listed. This catches PII leaks in code review.

---

## ADR-006: Error Handling — RFC 7807 Problem+JSON with i18n

### Decision
- Custom `AppError` class hierarchy in `common/errors/`.
- `GlobalExceptionFilter` translates everything (including `ZodError`, `Prisma.KnownError`, `HttpException`, unknown) into a consistent envelope.
- Error **codes** are stable machine-readable strings (`TALENT_COMPLETENESS_TOO_LOW`) defined in `packages/shared/src/errors/codes.ts`.
- **User-facing messages are translated on the client** from the code. The server returns the code + minimal params; it does **not** localize strings.

### Envelope (RFC 7807-inspired, flattened for ergonomics)
```json
{
  "type": "https://api.eccasting.com/errors/TALENT_COMPLETENESS_TOO_LOW",
  "code": "TALENT_COMPLETENESS_TOO_LOW",
  "status": 403,
  "title": "Profile not complete enough to apply",
  "detail": "Talent completeness is 45, minimum is 60.",
  "params": { "current": 45, "required": 60 },
  "requestId": "req_01HX...",
  "timestamp": "2026-04-18T12:00:00.000Z"
}
```

### AppError hierarchy
```ts
export abstract class AppError extends Error {
  abstract readonly code: string;
  abstract readonly status: number;
  constructor(public readonly detail: string, public readonly params: Record<string, unknown> = {}) { super(detail); }
}
export class NotFoundError extends AppError { code = 'NOT_FOUND'; status = 404; }
export class ForbiddenError extends AppError { code = 'FORBIDDEN'; status = 403; }
export class ValidationError extends AppError { code = 'VALIDATION_FAILED'; status = 400; }
export class ConflictError extends AppError { code = 'CONFLICT'; status = 409; }
export class RateLimitError extends AppError { code = 'RATE_LIMITED'; status = 429; }
// Domain-specific:
export class CompletenessTooLowError extends AppError {
  code = 'TALENT_COMPLETENESS_TOO_LOW';
  status = 403;
}
```

**Rationale:** returning codes (not strings) respects i18n sovereignty at the UI; server never picks a locale. Request ID in every error makes Sentry correlation trivial.

---

## ADR-007: Authentication — Phone OTP + Rotating JWT Pair, Refresh Tokens in DB with Redis Revocation Cache

> **Superseded in part (2026-11-02):** talents and producers sign in with **email + a 6-digit code** sent through Resend (`EmailPort`). Codes, attempt caps, resend cooldown and per-email/per-IP limits live in Postgres (`EmailOtp`, `AuthRateLimit`), not Redis. The phone is collected in onboarding (`PUT /v1/me/phone`) and is not verified. The JWT pair below is unchanged.

### Decision
**OTP flow:**
1. `POST /auth/otp/request { phone }` — generate 6-digit code, store `otp:{phone} = { hash, attempts, expiresAt }` in Redis with TTL 5 min. Rate-limit 5/hr/phone (ADR-012). Enqueue BullMQ `otp.send` job (ADR-013).
2. `POST /auth/otp/verify { phone, code }` — bcrypt-compare, on success upsert `User`, issue token pair, delete Redis key.

**Token strategy:**
- **Access JWT:** 15 min TTL, HS256, claims `{ sub, role, typ: 'access', jti }`.
- **Refresh JWT:** 30 day TTL, claims `{ sub, typ: 'refresh', jti, family }`.
- Refresh tokens **persisted in Postgres** (`RefreshToken` table: `id, userId, jtiHash, family, issuedAt, expiresAt, revokedAt, replacedById, userAgent, ip`).
- **Redis revocation cache:** `revoked:{jti} = 1` with TTL = remaining token life. Access-path check is Redis-only (sub-millisecond); DB is source of truth on refresh.
- **Rotation on refresh:** refresh issues a new pair; old refresh marked `revokedAt = now`, `replacedById = newJti`. Reuse detection: if a refresh arrives whose `jti` is already `revoked`, kill the whole `family` (classic reuse-detection pattern).

**Why DB + Redis cache (not Redis-only)?**
Refresh tokens are durability-critical (account security). Redis alone risks silent session loss on eviction. DB is truth; Redis accelerates the hot path.

### RBAC
- `@Roles(UserRole.PRODUCER)` decorator + `RolesGuard` using `Reflector`.
- **No CASL at MVP.** Resource-level ownership (producer owns their project) is enforced inside services via ownership checks. CASL is a fit once we have sharing/collaboration — not needed pre-launch.
- `@Public()` decorator to mark auth-exempt endpoints (OTP, health).
- `@CurrentUser()` decorator extracts `{ userId, role }` from the JWT payload.

### Minor-gate guard
A separate `MinorSafeguardGuard` attaches to talent-visibility-affecting endpoints — if `isMinor && guardianConsentStatus !== APPROVED`, the profile stays `HIDDEN` regardless of user input.

---

## ADR-008: Testing Strategy — Three-Tier Pyramid, Testcontainers for Integration

### Decision

| Tier | Scope | Tooling | DB | Mocks |
|---|---|---|---|---|
| Unit | Pure functions, mappers, matching scorer, completeness calculator, RBAC logic | Jest | none | none |
| Service | Service class with repository interfaces mocked | Jest + `jest-mock-extended` | none | repos mocked |
| Integration | Controller → Service → Repository → **real Postgres** + **real Redis** | Jest + Supertest + Testcontainers | real (Postgres 16 container) | external only (R2, SMS) |
| E2E | Full happy-path flows (signup → profile → apply) | Supertest against booted Nest app | real | stubbed `SmsPort`, `MediaPort` |

### Coverage rules
- **80% line coverage** target overall, but enforced as:
  - Services: **90%** (business logic must be tested).
  - Repositories: **exempted** from line coverage, covered via integration tests (testing Prisma queries in isolation is low-value).
  - Mappers: **100%** (field-by-field PII leak prevention).
  - Controllers: covered by integration tests only.
- Coverage is a quality signal, not a goal — treat missing integration tests as more critical than a 78% unit number.

### Test DB strategy
- **Testcontainers** (not a shared dockerized DB) — each CI run spins an ephemeral Postgres. Locally, a long-running `docker-compose` DB is fine.
- A single container is shared across a test file; **each test runs in a transaction that is rolled back** via a `DatabaseTestHelper.withRollback(fn)` wrapper. Fast and isolated.
- Migrations applied once at container boot via `prisma migrate deploy`.

### Fixture strategy — **Factories (via `fishery`)**, not builders, not fixtures-as-JSON
```ts
// test/fixtures/talent.factory.ts
export const talentFactory = Factory.define<Prisma.TalentProfileCreateInput>(() => ({
  displayName: faker.person.fullName(),
  dob: faker.date.birthdate({ min: 18, max: 40, mode: 'age' }),
  gender: 'FEMALE',
  city: 'Cairo', governorate: 'Cairo',
  categories: ['ACTOR'],
  languages: ['ar'], dialects: ['EGYPTIAN'],
  // ...
}));
```
**Why:** factories give `.build()` (no DB) and `.create()` (persisted) for free, and trait-based variants (`talentFactory.minor().create()`) keep tests readable.

---

## ADR-009: Config + Secrets — `@nestjs/config` + Zod validated schema

### Decision
- Single `env.schema.ts` using Zod; validated at boot; **boot fails hard if any required var is missing or malformed**.
- Env vars are **grouped by domain** in the parsed output (`config.get('db')`, `config.get('auth')`), not flat.
- **Zero secret defaults** — no fallback values for JWT secrets, R2 keys, SMS keys.

```ts
// apps/api/src/config/env.schema.ts
export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']),
  PORT: z.coerce.number().default(3000),

  DATABASE_URL: z.string().url(),

  REDIS_URL: z.string().url(),

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('30d'),

  SMS_PROVIDER: z.enum(['twilio', 'unifonic', 'stub']),
  SMS_API_KEY: z.string().optional(),
  SMS_FROM: z.string().optional(),

  R2_ACCOUNT_ID: z.string(),
  R2_ACCESS_KEY_ID: z.string(),
  R2_SECRET_ACCESS_KEY: z.string(),
  R2_BUCKET: z.string(),
  R2_PUBLIC_BASE_URL: z.string().url(),

  SENTRY_DSN: z.string().optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  OTP_TTL_SECONDS: z.coerce.number().default(300),
  OTP_MAX_PER_HOUR: z.coerce.number().default(5),

  RATE_LIMIT_SEARCH_PER_HOUR: z.coerce.number().default(120),
});
```

### Per-environment overrides
`.env.development`, `.env.test`, `.env.production` — only `.env.example` is committed.

### Production secret source
Secret Manager (AWS/GCP/Doppler) injects env at container start. No secrets on disk.

---

## ADR-010: Observability — Pino + Sentry + Request IDs

### Decision
- **`nestjs-pino`** for structured JSON logs. Redact `req.headers.authorization`, `req.body.password`, `req.body.code` (OTP).
- **Request ID:** `RequestIdInterceptor` generates a ULID per request (honoring an incoming `X-Request-Id` header), injected into Pino's child logger and into every error response.
- **Sentry:** `@sentry/node` initialized in `main.ts` before Nest boots; global filter attaches `requestId` + `userId` as Sentry tags.
- **Log levels per environment:**
  - dev: `debug`, pretty-print.
  - prod: `info`, raw JSON.

### Audit log strategy
Two separate concerns:
1. **Structured audit events** — persisted to a dedicated `AuditLog` table. Triggers: `talent.search`, `admin.project_approve`, `admin.project_reject`, `admin.verification_approve`, `minor.consent_approved`, `profile.deleted`. Schema: `id, actorId, action, subjectType, subjectId, params (jsonb), ip, userAgent, createdAt`.
2. **Search audit** — search queries persisted per §3b of MVP plan into the same `AuditLog` with `action = 'talent.search'` and `params = { filters, resultCount }`. Cost: one insert per search; 120/hr cap limits volume.

Audit writes happen via `AuditService.record(...)` called from services (never controllers). They are **fire-and-forget outside the main transaction** (enqueued as a lightweight job if Postgres write contention ever becomes a problem — not yet).

### Health checks
`/health/live` (process up) and `/health/ready` (Postgres + Redis reachable).

---

## ADR-011: Database Conventions

### Naming — Prisma defaults (camelCase models/fields, PascalCase tables)
Keep Prisma's defaults. Don't use `@@map` / `@map` to force snake_case — it's toil without benefit when the only consumer is Prisma Client. A future direct-SQL tool can read Prisma's reflection.

### Migration workflow
- **Dev:** `prisma migrate dev` generates migrations; every migration is committed.
- **CI:** `prisma migrate deploy --preview-feature` runs migrations against a fresh Testcontainers DB, then runs tests.
- **Prod:** migrations run as a pre-deploy job (Cloud Run job / ECS task) — **never at API boot**. Boot failure on migration error must not block requests on other replicas.

### Indexing — additions to the MVP schema
The draft schema has `@@index([gender, governorate, visibility])` and `@@index([lastActiveAt])` on `TalentProfile`. Missing indexes to add in the first migration:

```prisma
// TalentProfile — matching hot-path
@@index([completeness])
@@index([isMinor, guardianConsentStatus])
// GIN index on array columns via raw SQL migration:
//   CREATE INDEX talent_categories_gin ON "TalentProfile" USING GIN (categories);
//   CREATE INDEX talent_dialects_gin   ON "TalentProfile" USING GIN (dialects);
//   CREATE INDEX talent_skills_gin     ON "TalentProfile" USING GIN (skills);

// Role — feed queries
@@index([category, governorate])
@@index([createdAt])

// Project — moderation queue + producer lists
@@index([status, createdAt])
@@index([producerId, status])

// Application — both sides
@@index([talentId, status, createdAt])
@@index([roleId, status])

// Message — thread retrieval
@@index([threadId, createdAt])

// Shortlist — unique already covers (producerId, roleId, talentId)
@@index([producerId, createdAt])

// AuditLog
@@index([action, createdAt])
@@index([actorId, createdAt])
```

GIN indexes on `String[]` / enum-array columns are **essential** for the matching hard-filter step — without them, 10k-profile search misses the <500ms SLO.

### Soft delete — `deletedAt`, not status enum
- Add `deletedAt DateTime?` to: `User`, `TalentProfile`, `ProducerProfile`, `Project`, `MediaAsset`.
- Hard delete after 30 days via a nightly BullMQ job (PDPL right-to-be-forgotten).
- **No Prisma middleware for soft-delete** — it hides behavior and has bitten teams; every repository explicitly adds `where: { deletedAt: null }`. Verbose but honest.
- Status enums (e.g., `ProjectStatus.CLOSED`) are a distinct concept: lifecycle, not deletion. Don't conflate.

### PII columns
Postgres-level `pgcrypto` not used at MVP; `dob`, `guardianPhone`, `phone` stay plaintext with strict projection rules at the application layer. Revisit if a PDPL auditor requires column encryption.

---

## ADR-012: Security Baseline

### Decision
- **Helmet** — default config, `contentSecurityPolicy: false` (API only, not serving HTML).
- **CORS** — allowlist: Expo dev tunnel hosts in dev; prod app origins only.
- **Request size** — 1 MB global limit; media endpoints issue signed R2 URLs so upload bytes never touch the API.
- **`@nestjs/throttler` v5 with Redis storage** (`@nest-lab/throttler-storage-redis`):
  - Global: 100 req/min/IP.
  - `POST /auth/otp/request`: 5/hour/phone (key by phone, not IP).
  - `GET /talent/search`: 120/hour/producer (key by userId).
  - `POST /roles/:id/apply`: 30/hour/user.
- **File upload validation**:
  - Server issues **presigned PUT URLs with explicit content-type + size cap** (image ≤ 8 MB, video ≤ 100 MB).
  - On `POST /media` (asset registration), re-verify against R2 HEAD (Content-Type, Content-Length); reject mismatch and delete the object.
  - Magic-byte inspection only on admin-reviewed uploads (verification docs); for talent media, R2 metadata + client-side processing is sufficient at MVP.
- **OWASP Top-10 app-specific checklist**:
  - A01 Broken access control → RBAC guard + ownership checks in every producer-scoped endpoint.
  - A02 Crypto failures → bcrypt OTP at rest (cost 10), JWT HS256 with 32+ byte secrets.
  - A03 Injection → Prisma parameterized; no raw SQL except migrations.
  - A04 Insecure design → minor-safeguard guard, visibility matrix enforced in projection layer not controller.
  - A05 Misconfiguration → env Zod validation, helmet, CORS allowlist.
  - A07 Identification/auth → refresh-token reuse detection (ADR-007).
  - A08 Data integrity → prisma migration review in PRs.
  - A09 Logging → Pino + Sentry + audit log.
  - A10 SSRF → outbound HTTP only via allowlisted client (SMS/R2); no user-supplied URLs fetched server-side.

### Anti-leakage scanner (Phase 4, messaging)
Regex-based service: E.164 phone (`+20...`, `01XXXXXXXXX`), email, IG/WhatsApp handles. Flags message (`flagged = true`), emits `message.flagged` event, does not block send (per MVP spec).

---

## ADR-013: Background Jobs — BullMQ

### Queues
| Queue | Jobs | Concurrency | Retry | Idempotency |
|---|---|---|---|---|
| `otp` | `otp.send` | 10 | 3 attempts, exp backoff, 2s base | `jobId = otp:${phone}:${nonce}` |
| `media` | `media.process` (thumbnails, duration extraction) | 4 | 5 attempts, exp backoff, 10s base | `jobId = mediaId` |
| `completeness` | `completeness.recompute` | 5 | 3 attempts | `jobId = talent:${talentId}` + `removeOnComplete` |
| `notifications` | `notification.push`, `notification.email` | 10 | 5 attempts, exp backoff | `jobId = ${userId}:${eventId}` |
| `cleanup` | `cleanup.hard-delete`, `cleanup.expired-media` | 1 | 1 attempt | cron-scheduled |
| `audit` | (optional) `audit.record` async | 5 | 3 attempts | fire-and-forget |

### Rules
- **Idempotency is mandatory.** Every job carries a deterministic `jobId` derived from the entity it acts on + event nonce; BullMQ deduplicates.
- **Retry policy** — exponential backoff with a **dead-letter queue pattern** via `failedJobs` events piped to Sentry + a `*_dead` queue for manual replay.
- **No critical path in a job.** OTP send is the one borderline case — if the worker is down, OTP doesn't arrive. Mitigation: run worker in the same container as the API at MVP (`concurrency: 10`), split out when scaling.
- **Completeness recompute is debounced** — `ProfileUpdated` event fires often; BullMQ `removeOnComplete` + `jobId = talent:${id}` collapses bursts naturally.

### Processor layout
```ts
// apps/api/src/jobs/completeness/completeness.processor.ts
@Processor('completeness')
export class CompletenessProcessor {
  constructor(private readonly talentService: TalentService) {}
  @Process('recompute')
  async recompute(job: Job<{ talentId: string }>) {
    await this.talentService.recomputeCompleteness(job.data.talentId);
  }
}
```

---

## ADR-014: API Versioning — URL Prefix `/v1`

### Decision
Nest's URI versioning: `app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })`. All routes served under `/v1/...`.

### Rationale
- Trivial for mobile clients to pin and upgrade.
- Header-based versioning is invisible in logs/CDN metrics and confuses debugging.
- Coin-flip settled: URL wins for a mobile-first product where crawlers and CDNs matter.

---

## ADR-015: Pagination — Cursor-Based (Opaque Cursor)

### Decision
All list endpoints use **cursor pagination**. Offset is banned (including admin endpoints, so patterns stay uniform).

### Envelope
```json
{
  "data": [ /* items */ ],
  "pageInfo": {
    "nextCursor": "eyJpZCI6ImNrYWJjMTIzIiwiY3JlYXRlZEF0IjoiMjAyNi0wNC0xOFQxMjowMDowMC4wMDBaIn0",
    "hasNext": true,
    "limit": 20
  }
}
```

- Cursor = base64url of `{ "id": "...", "sortField": "..." }` — always includes a stable tiebreaker (id).
- `limit` default 20, max 50, except talent search which is hard-capped at 20 per page and **10 pages total** per MVP spec §3b.
- Request: `GET /roles?cursor=...&limit=20`.
- `CursorPaginator` helper in `common/pagination/` encodes/decodes cursors and wraps Prisma queries with the `cursor + skip: 1 + take: limit + 1` pattern to detect `hasNext`.

**Rationale:** cursor pagination is stable under insertions (the feed grows constantly), avoids deep-page cost, and plays well with the 10-page search cap (prevents scraping per visibility rules).

---

## ADR-016: Testing Infrastructure Setup

### Local
- `docker-compose.yml` — Postgres 16 + Redis 7.
- `.env.test` — points to local containers with a dedicated `ecc_test` database.

### CI
- **Testcontainers** spins containers per workflow job. No shared test DB — eliminates cross-PR pollution.
- Prisma migrations applied via `prisma migrate deploy` in `globalSetup`.
- Parallelism: Jest's `--workerIdx` creates one schema per worker inside the same container (faster than N containers).

### Seed strategy
- `apps/api/prisma/seed/taxonomy.egypt.ts` — **production seed** (governorates, cities, dialects, skill vocabulary). Idempotent, safe to re-run.
- `apps/api/prisma/seed/fixtures.dev.ts` — **dev-only seed**, guarded by `NODE_ENV === 'development'`. Creates 50 talent profiles, 10 producers, 5 projects.
- **Tests do not use seed scripts.** Tests use factories for maximum isolation and readability.

### Fixture library
```ts
// test/fixtures/index.ts — export from here, test files import only this
export * from './user.factory';
export * from './talent.factory';
export * from './producer.factory';
export * from './project.factory';
export * from './role.factory';
export * from './application.factory';
```

Factories accept a `prisma` client to support `create` under a test-scoped transaction.

---

## ADR-017: Phase 0 Build Order (For The Next Agent)

**Rule:** complete each step — including its tests and CI green — before moving to the next. No step may be skipped in the interest of velocity.

1. **Monorepo scaffold** — pnpm workspaces, root `package.json`, `tsconfig/base.json`, `eslint-config`, Prettier, commitlint, Husky pre-commit hook. Verify `pnpm -r build` succeeds with empty packages.
2. **`packages/shared` skeleton** — Zod DTO structure, enum mirrors, matching weights stub, error codes enum, `packages/shared/src/index.ts` barrel.
3. **`apps/api` NestJS bootstrap** — Nest CLI init, Pino logger, Sentry init in `main.ts`, global `RequestIdInterceptor`, `GlobalExceptionFilter`, `ZodValidationPipe`, `HealthModule` with Postgres + Redis indicators.
4. **`ConfigModule` with Zod** — `env.schema.ts`, boot fails on invalid env. Write config.service.spec.ts first (TDD).
5. **`PrismaModule` + schema** — full schema from MVP plan §3 + additions from ADR-011. First migration. Seed script split: `taxonomy.egypt.ts` + `fixtures.dev.ts`.
6. **`docker-compose.yml`** — Postgres 16 + Redis 7. `.env.example` committed. `pnpm db:up`, `pnpm db:migrate`, `pnpm db:seed`.
7. **`RedisModule` + `QueueModule` + `EventBusModule`** — ioredis client, BullMQ queue registration shells (no processors yet), `EventEmitter2` wrapper with typed event names.
8. **Testing infrastructure** — Testcontainers setup, Jest config for unit + integration + e2e, `DatabaseTestHelper.withRollback`, first factory (`userFactory`), verify a round-trip integration test passes in CI.
9. **CI pipeline** — GitHub Actions: `lint`, `typecheck`, `test:unit`, `test:integration` (with Testcontainers), `prisma format --check`, `prisma migrate diff --exit-code`. Required for PR merge.
10. **`AuthModule` skeleton** — `JwtAuthGuard`, `RolesGuard`, `@Public`, `@Roles`, `@CurrentUser`, `RefreshToken` table. Stubbed `SmsPort` implementation (no live Twilio yet — console logger). Full OTP request/verify flow with integration tests.
11. **`UsersModule`** — `GET /me`, `PATCH /me`, `DELETE /me` (soft-delete + cleanup job enqueue). Integration tests cover RBAC + soft-delete visibility.
12. **`MediaModule`** — presigned R2 URL endpoint, `POST /media` registration + R2 HEAD verification, `media.process` processor stub.
13. **Phase 0 exit criteria** — CI green, health endpoint returns `ok`, a test user can OTP-in end-to-end against local stack, `pnpm test:coverage` ≥ 80% on touched services.

Phase 1 begins with `TalentModule` and `ProducerModule` following the same discipline: schema → repo → service (with unit tests) → controller (with integration tests) → mapper (with 100% coverage).

---

## Summary of Decisions (One-Line Form)

| # | Topic | Decision |
|---|---|---|
| 001 | Repo | pnpm workspaces, `apps/api` + `apps/mobile` + `packages/shared` |
| 002 | Pattern | Module-per-feature with Controller → Service → Repository |
| 003 | Modules | Infra modules global; features isolated; cross-module via events or service DI |
| 004 | Prisma | Global `PrismaService`, per-feature repos accepting optional `tx` |
| 005 | DTOs | Zod + `nestjs-zod`, shared with Expo via `packages/shared` |
| 006 | Errors | RFC 7807-style envelope, stable codes, client does i18n |
| 007 | Auth | Phone OTP, JWT pair, refresh in DB + Redis revocation cache, reuse detection |
| 008 | Testing | Unit + Service + Integration (Testcontainers) + E2E; factories via fishery |
| 009 | Config | `@nestjs/config` + Zod, hard-fail on boot, no secret defaults |
| 010 | Observability | Pino + Sentry + request ID + audit log table |
| 011 | DB | Prisma defaults, GIN indexes on array columns, explicit soft-delete |
| 012 | Security | Helmet, CORS allowlist, `@nestjs/throttler` Redis-backed, R2 presigned uploads |
| 013 | Jobs | BullMQ, 6 queues, mandatory idempotent `jobId`, dead-letter to Sentry |
| 014 | Versioning | URL prefix `/v1` |
| 015 | Pagination | Cursor-based, opaque cursor, 10-page cap on search |
| 016 | Test infra | Testcontainers in CI, docker-compose locally, factories not fixtures |
| 017 | Build order | 13-step Phase 0 sequence |
