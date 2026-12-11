# Round 4 set 1 — backend ↔ mobile contract

The backend and mobile sessions build in parallel and can't see each other's code, so they meet here.
Implement exactly this. If one side finds the contract can't work, it says so in its PR description
and **does not invent a different shape**; the owner reconciles.

Error envelope: the existing API error shape. `code` is from `src/shared/errors/codes.ts`, plus
`params`, the same way `SIGNUP_REQUIRED` and `OTP_RESEND_COOLDOWN` (`params.retryAfterSeconds`) do it.

## A1 — Sign-up with an email that already has an account
- Endpoint: the existing OTP verify endpoint (`AuthService.verifyOtp`).
- **When:** the code is correct, a `signup` block is present, and the email belongs to a *finished*
  account.
- **Then:**
  - HTTP **409**, `code: "ACCOUNT_EXISTS"`, `params: { role: "TALENT" | "PRODUCER" }`, where `role` is
    the existing account's role.
  - The code is **not consumed**, and nothing on the account changes (no name overwrite).
  - An immediate retry of verify with the **same code and no `signup` block** signs in normally.
  - The 409 only comes after a correct code, so emails can't be probed.
- A user row that never finished sign-up (if such rows exist) still completes sign-up as today. The
  backend decides what "finished" means and documents it in the PR.
- Admin accounts keep today's behaviour (`ADMIN_AUTH_REQUIRED`).
- **Mobile:** on `ACCOUNT_EXISTS`, show a sheet (not a toast): "This email already has an account" +
  "It's a talent account." / "It's a producer account." Two actions:
  - **Sign in** (primary): verify again with the same code, no `signup`, then the normal post-login
    route.
  - **Use another email**: back to email entry.

## A3 — Verification status page and notice routing
- **No push payload change.** `actionRoute` stays `/verify-producer` for producer verification kinds
  and `/verify-identity` for talent kinds, so round-3 builds keep working.
- **Mobile** makes both routes **status-first**:
  - a list of the user's checks, each with its kind, state in words + icon (not submitted / in review
    / approved / rejected), submitted date, the rejection reason when rejected, and the action
    Start / Resubmit, which opens the existing submit form (moved behind the page, e.g.
    `/verify-producer/submit`);
  - an empty state when nothing has been submitted;
  - a producer "Verification" row in Me/Settings that opens it and shows the current state.
- **Backend:** `GET /v1/verifications/me` (exists, returns `VerificationView[]`) must expose, for
  each check: `id`, `kind`, `status`, a submitted timestamp, a reviewed/decided timestamp if
  available, and `rejectionReason` (null unless rejected). Add any missing field **additively**.
  Never expose document keys/URLs or reviewer identities. If talent Didit state isn't reachable
  through an endpoint the app already uses, say so in the PR instead of adding one.
- **Mobile** reads only the fields above. Treat any unknown `kind`/`status` value as a generic row
  (A2 will add kinds later).

## C1 — App-icon badge
- The server owns the number.
  - Add **`badge: number`** (integer ≥ 0) to the response of `GET /v1/notifications/me/unread-count`
    (`UnreadCountResult`). It's additive; existing fields stay.
  - `badge` = what the user hasn't seen: unread bell notifications + unread message threads, with no
    double counting. `MessageReceived` events also create bell notification rows, so pick one
    source for messages. The definition goes in a code comment and the PR.
- Every Expo push carries `badge` with the same value for its recipient, computed at send time with
  cheap indexed counts.
- **Mobile:**
  - Whenever it (re)fetches the notifications unread count, it calls
    `Notifications.setBadgeCountAsync(badge)`. That happens on app start, on return to foreground,
    after mark-read / mark-all-read, and after opening a thread.
  - It falls back to the old fields if `badge` is missing (old server).
  - It clears to 0 on sign-out.
  - One small module owns this.
  - Android channels: don't rename them (ids are shared with the backend). Make `showBadge: true`
    explicit only if the API allows it without a new channel id.

## C2 — Notifications-off tips (mobile only)
No backend changes.

## G — Required project dates
- **New codes:** `PROJECT_APPLY_DEADLINE_REQUIRED`, `PROJECT_APPLY_DEADLINE_PAST` and
  `PROJECT_APPLY_DEADLINE_AFTER_SHOOT` (all **409**, the status that
  `PROJECT_SHOOT_DATES_REQUIRED` uses; owner decision 2026-12-11 — the earlier "400/422" was a
  mistake. Clients key on `code`, never on the status).
- **Required:** submitting a project (and any path toward review/publish) without `applyDeadline`
  fails with `PROJECT_APPLY_DEADLINE_REQUIRED`.
- **Day rule:** compare **Cairo calendar days** (Africa/Cairo).
  - `PROJECT_APPLY_DEADLINE_PAST`: the deadline day is before today.
  - `PROJECT_APPLY_DEADLINE_AFTER_SHOOT`: the deadline day is after the shoot-start day (only checked
    when a shoot start exists).
  - The backend checks how the auto-close job treats the deadline and keeps that consistent; it
    documents the result in the PR.
- **On update:** validate only when `applyDeadline` or the shoot start actually changes. Editing other
  fields of a live project whose deadline is past or missing (legacy) still succeeds.
- **Mobile:**
  - Dates & location wizard step: shoot dates and deadline are required, checked when Continue is
    pressed, with errors shown under the fields.
  - Quick picks: "1 week before shoot", "3 days before shoot" and "Pick a date". A pick that lands
    in the past is hidden; with no shoot date, only "Pick a date" shows.
  - The submit blocker includes the deadline.
  - Editing a live project requires a deadline.
  - Map the 3 codes to the deadline field.
  - New hint copy, without "optional".
