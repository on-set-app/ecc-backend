# Round 4 set 1 — cloud session handoff

The owner moved this work from a laptop session to Claude Code cloud sessions so they can steer it
from their phone. There is one session per repo: **backend** (`on-set-app/ecc-backend`) and
**mobile** (`on-set-app/ecc-mobile`). Both start on branch `feat/production-round-4-set1`, which holds
these docs.

Read, in order: this file, `AGENT-BRIEF.md`, `SET1-CONTRACT.md`, then `PLAN.md` (§0, §1, and §2
A1, A3, C1, C2 and G).

## How to work (owner's standing instructions)
- **Make the best-practice calls yourself and keep going.** Don't stop to ask about anything the
  plan, contract or code can settle; record your call in the PR. Ask the owner only about
  irreversible or outward actions beyond pushing this branch and opening its PR.
- **Never merge, never push to main, never deploy.** The owner merges on their phone, and deploys
  happen from their laptop.
- Be honest: claim nothing you didn't verify. Report failures with their output.
- **Context management (the owner asked for this explicitly):**
  - Keep the work in subagents so your own context stays small.
  - After every milestone (agents launched, a workstream merged, checks green, PR opened), append a
    dated line to `docs/round-4/PLAN.md` §5 "Status log" with branch, commits and check results.
    Then commit and push.
  - If your context gets compacted, re-read this file and §5 first.

## Steps
1. Install deps and start Postgres/Redis (see `AGENT-BRIEF.md`). Confirm the test suites run on a
   clean `origin/main` baseline, and note any pre-existing failures so they aren't blamed on this
   work.
2. Launch **one subagent per workstream, in parallel, each in its own git worktree** (sub-branch
   `r4/<ws>` off `feat/production-round-4-set1`). Give each subagent:
   - its section below;
   - pointers to `AGENT-BRIEF.md`, `SET1-CONTRACT.md` and `PLAN.md`;
   - its own scratch DB name and redis db number.
3. As each finishes, review its report and diff. Send back real problems (bugs, contract drift,
   missing tests, `ar` parity, RTL rules), then merge its sub-branch into
   `feat/production-round-4-set1`. Locale files will conflict: resolve them by keeping both sides'
   keys.
4. On the integrated branch, run the full checks from `AGENT-BRIEF.md`.
5. Run one **independent code review** with a fresh reviewer subagent that gets the diff, not your
   conclusions. Fix every confirmed bug.
6. Push and open the PR against `main`.
   - **Title:** `feat: production round 4 — set 1 (<repo>)`.
   - **Body:**
     - what changed per workstream;
     - the contract points;
     - decisions you made;
     - the test plan with exact results;
     - anything not run, which includes on-device checks;
     - the list of new strings EN/AR.
   - Tell the owner the PR link and the summary.
7. Drop the scratch DBs and remove the worktrees and sub-branches.

## Backend session — workstreams
- **A1 (backend):** see the contract.
  - Code: `src/modules/auth/auth.service.ts` (`verifyOtp`, `applySignup`). Today an existing email
    plus `signup` consumes the code, signs in and overwrites the old account's `fullName`.
  - Investigate whether a user row can exist without a finished account (an abandoned sign-up,
    missing role or profile). Such rows must still be able to sign up.
  - Make sure attempt counters don't break the immediate same-code retry.
  - Tests: unit + the auth integration spec, covering:
    - existing email + signup → 409 with role, and the code still works;
    - the same-code sign-in succeeds;
    - the name stays unchanged;
    - a new-email sign-up is unchanged;
    - a half-made user can still sign up.
- **A3 (backend):** check `GET /v1/verifications/me` and `VerificationView` against the contract.
  - Add the missing fields additively, with tests: shape, auth scope (only the caller's rows) and no
    document keys.
  - Leave `notification.listener.ts` `actionRoute` values unchanged.
- **C1 (backend):** add `badge` to `UnreadCountResult` and to every push in
  `src/modules/push/push.service.ts`, per the contract.
  - Look at how `MessageReceived` notifications relate to thread unread counts, and pick a definition
    with no double counting.
  - Check the indexes; add a migration only if a count would scan.
  - Avoid an N+1 count per recipient in batch sends where practical.
  - Tests: unit + integration.
- **G (backend):** the new codes and rules, per the contract.
  - Find where `PROJECT_SHOOT_DATES_REQUIRED` is thrown and mirror its conditions (e.g. shoot modes
    without fixed dates).
  - Check the auto-close job's deadline semantics.
  - Tests: unit + integration for create, update (including legacy live project edits) and submit.

## Mobile session — workstreams
- **A1 (mobile):** the `ACCOUNT_EXISTS` sheet and its two actions, per the contract.
  - Mirror the code in mobile shared.
  - Discard funnel/sign-up draft state where appropriate.
  - Tests for the state logic.
- **A3 (mobile):** status-first `/verify-producer` and `/verify-identity` pages, per the contract.
  - The submit forms move behind them.
  - Add the producer Me/Settings "Verification" row.
  - Investigate what `/verify-identity` (Didit flow) shows in each state today.
  - Tests: status → row mapping, empty state, notice routing (push tap via
    `src/lib/push-tap-handler.ts` and bell rows in `app/notifications/index.tsx`).
- **C1 (mobile):** a badge sync module per the contract.
  - Uses `setBadgeCountAsync`, with the fallback when `badge` is missing; clears on sign-out.
  - Android `showBadge` note.
  - Tests with mocked expo-notifications.
- **C2 (mobile):** "notifications are off" tips, per PLAN §2 C2.
  - A permission hook (status + `canAskAgain`) that re-checks when the app returns to the foreground
    and runs the existing push-token registration once permission becomes granted.
  - One shared tip component (existing banner/callout style, dismiss control ≥ 44pt). Its action:
    - undetermined → our explainer `/notification-primer`, user-initiated, so it bypasses the
      primer's auto-show cap and snooze (`src/lib/notification-primer.ts`);
    - Android denied with `canAskAgain` → ask directly;
    - otherwise `Linking.openSettings()`.
  - Tips only show when notifications are off **and** the first-run explainer has already had its
    chance.
  - Placements:
    - top of the Notifications inbox and the Settings → Notifications row (shows "Off"): always
      shown while off;
    - after a talent sends an application, after a producer submits a project, and the top of the
      Messages tab: "moment" tips, at most **one per app session**, each dismissible for **30 days**
      (a persisted storage-key constant).
  - Copy: say the benefit; buttons read "Turn on notifications" / "Open Settings", never "Allow".
  - Tests: a pure decision function, the throttle, and the foreground re-check.
- **G (mobile):** per the contract.
  - The wizard's Dates & location step (under `app/projects/**`).
  - `src/lib/project-submit-check.ts`.
  - The logistics edit screen for live projects.
  - Quick picks using Cairo-day math.
  - Map the 3 error codes to the field.
  - Rewrite `applyDeadlineHint` EN/AR.
  - Tests.
