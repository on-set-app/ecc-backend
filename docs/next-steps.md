# Next Steps — Egyptian Casting Platform

**Owner:** Mario
**Last updated:** 2026-04-18
**Purpose:** Survive context resets. This is the single source of truth for "what's built, what's next, in what order."

---

## 1. Repository Layout (new)

The monorepo was restructured on 2026-04-18 to give the backend and the mobile app
peer top-level directories under the `egyptian-casting-platform` umbrella.

```
egyptian-casting-platform/
├── backend/                  # NestJS API (was apps/api)
│   ├── src/
│   ├── prisma/
│   ├── test/
│   └── package.json          # @ecc/api
├── mobile/                   # Expo client — not yet scaffolded
│   └── README.md
├── packages/
│   ├── shared/               # Zod DTOs, enums, taxonomy, error codes
│   ├── tsconfig/             # Shared tsconfig presets
│   └── eslint-config/        # Shared ESLint config
├── docs/                     # mvp-plan.md, backend-architecture.md, this file
├── scripts/                  # setup-local-db.sh, etc.
├── docker-compose.yml
├── pnpm-workspace.yaml       # ['backend', 'mobile', 'packages/*']
└── package.json              # root workspace
```

### Why this shape

- Two peer project directories match the brief: "BE project / mobile project, both under the main one."
- Package filters stay name-based (`pnpm --filter @ecc/api ...`), so none of the root scripts changed.
- `packages/*` stays at root because it is shared between backend and mobile.

### What changed in the filesystem

- `apps/api/*` → `backend/*`
- `apps/` directory removed
- `mobile/` created (placeholder README only)
- `pnpm-workspace.yaml` updated
- Prisma client regenerated; typecheck + 55 unit tests green post-move

### Historical note

`docs/mvp-plan.md` §4 and `docs/backend-architecture.md` still say `apps/api` / `apps/mobile`
in places. Those references are stale — the canonical layout is this file. Do NOT
rewrite the historical docs; update them incrementally as each section is touched.

---

## 2. MVP Endpoint Gap

Total endpoints specified in `docs/mvp-plan.md` §7: **~45**.
Implemented today: **21**. Missing: **24**.

Implemented (as of 2026-04-18):

- `POST /auth/otp/request`, `POST /auth/otp/verify`, `POST /auth/refresh`, `POST /auth/logout`
- `GET /me`, `DELETE /me` (PDPL soft-delete cascade)
- `POST /talents/me`, `GET /talents/me`, `PATCH /talents/me`, `PATCH /talents/me/privacy`, `GET /talents/:id`
- `POST /talents/me/block`, `DELETE /talents/me/block/:producerId`
- `POST /producers/me`, `GET /producers/me`, `PATCH /producers/me`, `GET /producers/:id`
- `POST /media/upload-url`, `POST /media`, `GET /media`, `DELETE /media/:id`

See phase-by-phase gap in §4 below.

---

## 3. Strategy: Option A — Lockstep

Chosen on 2026-04-18. Backend and mobile advance phase-by-phase together:
never ship a mobile screen without a backend endpoint, never ship a backend
endpoint with no screen to exercise it.

Alternatives considered:
- **Option B (backend-first):** finish the whole API before touching mobile. Rejected — delays feedback and risks shipping endpoints the mobile UI never needed.
- **Option C (mobile-first with mocks):** scaffold mobile against mocked data. Rejected — doubles the integration work later.

---

## 4. Phase Roadmap

Phases map to `docs/mvp-plan.md` §4. Status legend: **DONE** / **WIP** / **TODO**.

### Phase 0 — Foundation (DONE, with gaps)

- [x] Monorepo + pnpm workspaces + shared package
- [x] NestJS bootstrap, Pino logger, global guards, error filter
- [x] Prisma schema + migrations + Egypt seed
- [x] `.env.example` + docker-compose
- [ ] Expo project scaffold (blocked on mobile dir being empty)
- [ ] CI pipeline (GitHub Actions)
- [ ] Sentry wired in both apps

### Phase 1 — Identity & Profiles (BACKEND MOSTLY DONE)

Backend:
- [x] Phone OTP + JWT pair + refresh rotation with reuse detection
- [x] Talent + Producer profile CRUD
- [x] Privacy controls
- [x] Minor auto-flag via completeness pipeline
- [x] `POST /media/upload-url` (signed R2 PUT)
- [x] `POST /media` (register uploaded asset)
- [x] `GET /media` (list own assets)
- [x] `DELETE /media/:id` (soft-delete + best-effort R2 purge)
- [x] `DELETE /me` (PDPL soft-delete cascade; 30-day hard-purge job still TODO)
- [x] `POST /talents/me/block`, `DELETE /talents/me/block/:producerId`
- [ ] 30-day PDPL hard-purge job
- [ ] Orphan-asset reaper job (R2 objects without a `MediaAsset` row)

Mobile (all TODO):
- [ ] Expo Router scaffold + i18next AR/EN + RTL flip
- [ ] Liquid Glass token import
- [ ] OTP phone screen → code screen → role picker
- [ ] Talent onboarding wizard (5 steps)
- [ ] Producer onboarding wizard
- [ ] Media picker + signed upload + progress
- [ ] Privacy settings screen
- [ ] Profile view (own + public)

### Phase 2 — Projects & Roles (TODO)

Backend:
- [ ] `POST /projects`, `PATCH /projects/:id`, `POST /projects/:id/submit`
- [ ] `GET /projects/me` (producer's own), `GET /projects/:id` (after approval)
- [ ] `POST /projects/:id/roles`, `PATCH /roles/:id`, `DELETE /roles/:id`
- [ ] Admin moderation queue: `GET /admin/projects/pending`, `POST /admin/projects/:id/approve|reject`
- [ ] Project lifecycle state machine (draft → pending → active → closed)

Mobile:
- [ ] Project creation wizard
- [ ] Role editor (criteria builder — category, age range, height range, skills, dialects)
- [ ] Producer dashboard: my projects, status badges

### Phase 3 — Discovery & Applications (TODO — matching core)

Backend:
- [ ] `GET /roles/feed` (talent, scored + paged)
- [ ] `GET /talent/search` (producer, RBAC + rate-limited + audit-logged)
- [ ] `POST /roles/:id/apply` (talent)
- [ ] `GET /applications/me` (talent)
- [ ] `GET /roles/:id/applications` (producer)
- [ ] `POST /shortlists`, `POST /shortlists/:id/items`, `DELETE /shortlists/:id/items/:talentId`
- [ ] Matching service (`packages/shared/matching/weights.ts` → rank applied)
- [ ] BullMQ feed pre-computation job

Mobile:
- [ ] Talent home feed (scored role cards)
- [ ] Role detail → apply flow
- [ ] Producer search filters UI
- [ ] Shortlist management UI
- [ ] Application tracker (talent + producer views)

### Phase 4 — Messaging & Bookings (TODO)

Backend:
- [ ] `POST /threads`, `GET /threads/me`, `GET /threads/:id/messages`, `POST /threads/:id/messages`
- [ ] Anti-leakage scanner (phone/email regex → redact + flag)
- [ ] Typing indicators via WS (or long-poll fallback)
- [ ] `POST /bookings`, `PATCH /bookings/:id/status`
- [ ] `POST /ratings` (post-booking, mutual)

Mobile:
- [ ] Inbox + thread view with gentle redaction UI
- [ ] Booking offer/accept/decline flow
- [ ] Rating submission

### Phase 5 — Trust & Admin (TODO — last mile)

Backend:
- [ ] `POST /verifications` (ID/guardian consent upload)
- [ ] `POST /admin/verifications/:id/approve|reject`
- [ ] `POST /reports`
- [ ] `GET /admin/reports`, moderation action endpoints
- [ ] Admin console endpoints (users, projects, roles, flags)

Mobile:
- [ ] Verification upload flow
- [ ] Report button on profiles/threads
- [ ] Guardian consent flow for minors

---

## 5. Review-Finding Backlog (items 7–16)

From the consolidated code-reviewer + security-reviewer pass on 2026-04-18.
Items 1–6 already applied (placeholder-secret validator, atomic OTP rate-limit,
CAS refresh rotation, `@Public()` on public GETs, distributed throttler, dedicated
OTP HMAC secret).

### HIGH

7. ~~`findOrCreateUserByPhone` is a read-then-write race. Replace with `prisma.upsert`.~~ **Done 2026-04-18.**
8. ~~OTP hash comparison uses `!==`. Swap for `crypto.timingSafeEqual`.~~ **Done 2026-04-18.**
9. ~~Pino redact paths don't include `req.body.phone`. Phones leak to logs on OTP requests.~~ **Done 2026-04-18.**
10. `backend/` has no `.eslintrc.cjs`. Add one extending `@ecc/eslint-config`.

### MEDIUM

11. OTP error codes (`OTP_INVALID` vs `OTP_EXPIRED`) enumerate phone state. Collapse into single `OTP_INVALID_OR_EXPIRED`.
12. SMS provider hardcoded to stub. Factory keyed on `SMS_PROVIDER` (stub / twilio / unifonic).
13. Add per-item length bounds in skills/languages Zod arrays.
14. `TalentRepository.findByUserId` should return `TalentWithMedia`; remove the casts in the controller.
15. `ttlToSeconds` in `token.service.ts` is a loose regex. Move format validation into the Zod env schema.

### LOW

16. Enable `app.set('trust proxy', 1)` for correct client IPs behind proxies.
17. Revisit `contentSecurityPolicy: false` in helmet — set an API-appropriate policy.

---

## 6. Immediate Critical Path (next 2 sprints)

Goal: unblock mobile Phase 1 bring-up while closing the backend Phase 1 gap.

### Sprint 1 (this week)

**Backend:**
1. ~~Media module: upload-url + register + delete~~ **Done.**
2. ~~Account deletion endpoint (PDPL)~~ **Done.**
3. ~~Block/unblock endpoints~~ **Done.**
4. ~~Review-finding fixes 7, 8, 9 (data races + timing-safe compare + log redaction)~~ **Done.**

**Mobile (in progress):**
5. ~~Scaffold Expo project in `~/ecc-mobile`~~ **Done** (Expo SDK 54 + Expo Router).
6. ~~Wire shared DTOs~~ **Done** — local `src/shared/` with copied auth DTOs + UserRole enum (no cross-repo dependency; repos are fully independent per 2026-04-18 split).
7. ~~Expo Router + AR/EN + RTL smoke screen~~ **Done** — i18next + expo-localization, language toggle flips `I18nManager` RTL.
8. Liquid Glass tokens — still TODO (defer to Sprint 2 to unblock OTP screen first).

### Sprint 2

**Backend:**
9. Review-finding fixes 10–15
10. ~~Integration tests: OTP → pair → refresh → reuse chain~~ **Done 2026-04-18** (local Postgres + Redis, no Docker; `test/integration/auth-flow.spec.ts`, 5 tests green).

**Mobile:**
11. OTP request + verify screens (wire to real backend)
12. Role picker
13. Talent onboarding wizard step 1–2 (basic info + location)

---

## 7. Open Questions

- **SMS provider:** Twilio or Unifonic for Egypt? Affects Phase 1 mobile launch. Decision needed before Sprint 1 ends.
- **Guardian consent UX:** upload-only, or signed e-form? Compliance-sensitive; park for Phase 5 but collect legal input now.
- **Payments:** MVP plan says no payments in MVP. Confirm before Phase 4 bookings design locks in.

---

## 8. How to use this file

- Before starting work, read §4 to find your phase's current status.
- When a checkbox flips, edit this file in the same commit.
- When a phase closes, move the remaining TODOs into the next phase or into §5.
- Keep this file under 300 lines. If it grows beyond that, spin out a per-phase file.
