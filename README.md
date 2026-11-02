# Egyptian Casting Platform — Backend

Standalone NestJS API for the Egyptian Casting Platform.

## Stack

- NestJS 10 + TypeScript
- Prisma 5 (PostgreSQL)
- Redis (ioredis), optional: only auth still uses it (no BullMQ)
- Cloudflare R2 (S3-compatible) for media
- Zod DTOs (owned in-repo under `src/shared/`)
- Pino logging
- Jest unit + integration + E2E tests

## Relationship to the mobile app

This repo is independent of `ecc-mobile`. There is **no shared code** between them.
DTOs defined under `src/shared/` are the backend's source of truth; the mobile app
maintains its own copy and updates it manually when endpoints change. API stability
is guaranteed by URL versioning (`/v1/...`) and integration tests.

## Quick start

```bash
pnpm install
cp .env.example .env
docker compose up -d postgres redis
pnpm db:migrate
pnpm db:seed
pnpm dev
```

## Scripts

| Command | Purpose |
|---------|---------|
| `pnpm dev` | Start with hot reload |
| `pnpm typecheck` | TypeScript check (no emit) |
| `pnpm test:unit` | Unit tests |
| `pnpm test:integration` | Integration tests (testcontainers) |
| `pnpm db:migrate` | Apply migrations |
| `pnpm db:seed` | Seed Egypt taxonomy |

## Path aliases

- `@shared` / `@shared/*` → `src/shared/*`
- `@common/*` → `src/common/*`
- `@config/*` → `src/config/*`
- `@infra/*` → `src/infra/*`
- `@modules/*` → `src/modules/*`

## Documentation

See `docs/`:
- `mvp-plan.md` — product scope
- `backend-architecture.md` — system design
- `next-steps.md` — active roadmap
