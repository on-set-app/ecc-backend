# Round 4 — rules for every agent (cloud edition)

Product: ON-SET, a casting marketplace for Egypt. Talent and producers use an Expo / React Native app
(repo `on-set-app/ecc-mobile`). The API is NestJS + Prisma on Cloud Run (`on-set-app/ecc-backend`), and
the admin panel is Next.js (`on-set-app/ecc-admin`). The product plan is `docs/round-4/PLAN.md`; the
backend↔mobile contract for set 1 is `docs/round-4/SET1-CONTRACT.md`. Both files are identical in the
backend and mobile repos.

## Git and PRs
- The working branch is `feat/production-round-4-set1`, cut from `origin/main`.
- Use one git worktree + sub-branch per workstream (`r4/<ws>`) so parallel agents don't collide, then
  merge them into the working branch.
- Use conventional commits (`feat(auth): …`), and commit often. Never use `--no-verify`. End every
  commit message with:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- **Push the working branch and open one PR per repo against `main`. Never merge it**, never push to
  `main`, never deploy: the owner merges and deploys. Subagents commit only; the session's main
  agent integrates, pushes and opens the PR.
- End PR descriptions with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- No secrets in code, commits, logs or chat. If a task truly needs a secret, stop and say so.

## Environment (cloud VM)
- Start the services: `sudo service postgresql start` and `sudo service redis-server start` (try
  without sudo if it fails).
- Backend: `pnpm install --frozen-lockfile`, then `pnpm db:generate`.
  - Create one scratch DB per agent, e.g. `ecc_test_r4_<ws>`.
  - Integration tests read `TEST_DATABASE_URL` (default in `test/helpers/global-setup.ts` points at
    port 5433; override it to the VM's Postgres) and `TEST_REDIS_URL` (use a distinct redis db
    number per agent).
  - Run `prisma migrate deploy` on the scratch DB if global-setup doesn't.
- Mobile: Node 24 (`.nvmrc`), `pnpm install --frozen-lockfile`.
- If a tool or service can't be installed, say exactly what was not run. Never claim a check passed
  that you didn't run.

## Checks before every commit you hand back
- **Backend:** `pnpm typecheck`, `pnpm lint`, `pnpm test:unit` (targeted while working, full suite
  at the end), and `pnpm test:integration -- <spec>` for every integration spec you touched or that
  covers your change.
- **Mobile:** `pnpm typecheck`, `pnpm lint`, `pnpm test -- --maxWorkers=3` (targeted while working,
  full suite at the end).
- **TDD:** write the failing test first. Every behaviour change needs a test.

## Code rules
- **Contracts:** backend `src/shared/**` is the source of truth. Mobile hand-ports the shared types
  (zod v4, single quotes); the backend uses zod v3. Error codes and DTO fields must match
  `SET1-CONTRACT.md` byte for byte. Don't edit the admin repo in set 1.
- **Named constants:** no magic strings that cross files (error codes, storage keys, routes, event
  names). Use the existing constants modules.
- **Mobile layout direction:** start/end styles only (`marginStart`, `paddingEnd`, `start: 0`…). Get
  direction via `useLayoutDirection` / `useIsRtl`. Never `I18nManager`, never physical left/right.
- **Locales:** mobile `en.json` and `ar.json`. Edit them with exact string edits, not by rewriting the
  file.
  - Keep key parity. `ar` has extra plural forms (`_zero/_two/_few/_many`), which is expected.
  - Arabic is **Egyptian colloquial**, per `docs/i18n/ar-eg-style.md` (mobile); read it first.
  - **Latin digits only** in Arabic: never ٠–٩. The test `src/i18n/arabic-copy-policy.test.ts`
    enforces this.
  - Backend user-facing Arabic (notification templates) follows the same rules.
- **UI:**
  - Use the existing design-system components in `src/design/**` and their tokens. No new visual
    styles.
  - Touch targets ≥ 44pt; nothing conveyed by colour alone; Reduce Motion respected; a VoiceOver
    label on every control.
  - Text-only header actions in native modals use NativeHeader `leftAction`/`rightAction`. React
    views inside iOS bar items froze an earlier TestFlight build.
- **Form errors (until the app-wide validation rework, set 2):** no new `toast.showErrors` and no
  toasts for validation. Show the error as text under the field, in the screen's flow, never
  floating over the primary button.
- **Old app builds:** testers keep the round-3 build for a while. Backend changes must stay
  compatible with it: additive fields only, no renamed routes in push payloads, and new error codes
  are acceptable (the old app shows them generically).
- Keep files under ~400 lines and functions under ~50 where practical, and follow the surrounding
  patterns.

## A subagent's final report
1. Sub-branch and commits (`git log --oneline feat/production-round-4-set1..HEAD`).
2. What changed, in bullets.
3. The exact checks run, with counts. Say plainly what failed or wasn't run.
4. Decisions the plan didn't settle, and open questions.
5. Every new user-facing string as `key: EN / AR`.
