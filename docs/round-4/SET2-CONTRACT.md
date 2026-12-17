# Round 4 set 2 — backend ↔ mobile contract

Written by the mobile session on 2026-12-12 from the owner's answers. The backend and mobile sessions
can't see each other's code, so they meet here. Implement exactly this. If one side finds a point
can't work, it says so in its PR description and **does not invent a different shape**; the owner
reconciles. Copy this file unchanged into `ecc-backend` `docs/round-4/`.

Set 2 ships as three mobile PRs:
1. **PR 1** — email-first sign-up, intro photo screens, account-type screen, Calendar removal.
   Needs **Part 1** below.
2. **PR 2** — producer sign-up and business verification. Needs **Part 2** (a draft: the backend
   confirms or corrects the names in its PR before mobile PR 2 starts).
3. **PR 3** — icon motion and the Liquid Glass tab bar. No backend work.

Error envelope and conventions are as in `SET1-CONTRACT.md`. Everything is additive: round-3 and
set-1 builds keep working.

## Owner decisions this contract rests on (2026-12-12)
- The app asks for the email first and says right away when it already has an account. Showing
  that before the code is checked is accepted, **with rate limiting**.
- One role per email. An existing email goes to sign-in and uses the account's own role; there is
  no role-mismatch screen.
- Order: intro photos → email → code → account-type screen (**new users only**) → the rest of
  sign-up. Existing accounts never pick a role.
- Consent is taken only on the account-type screen.
- First-launch language follows the phone: English when the phone is set to English, Arabic
  otherwise.
- Producer documents — **changed 2026-12-17 (owner):** a company needs only the representative's
  national ID (`REPRESENTATIVE_ID`, both sides); Commercial Registry, Tax ID, business licence and
  agency credentials are optional. An individual producer needs only a national ID
  (`NATIONAL_ID`); a passport is optional. Optional documents are reviewed but never grant, renew
  or move the dates. (Until 2026-12-17 a company also needed the registry and Tax ID, and an
  individual's passport counted as their ID.)
- A producer approval expires 12 months after it was granted. Live projects stay live; new projects
  can't go live until the producer re-verifies.
- Producers can skip verification, but their first project can't go live until approved.

---

## Part 1 — email-first sign-up (mobile PR 1)

### 1.1 New endpoint: email status
- `POST /v1/auth/email/status`, anonymous.
- Body: `{ "email": string }`, validated like `OtpRequestInput.email` (`LoginEmail`: trimmed,
  lower-cased, ≤ 254).
- 200: `{ "exists": boolean }`.
  - `exists` is `true` exactly when the email belongs to a **finished** account, using the same
    definition of "finished" the backend chose for `ACCOUNT_EXISTS` in set 1. Admin accounts count
    as existing (sign-in then answers `ADMIN_AUTH_REQUIRED` as today).
  - No role, name or any other field is returned.
- It sends no email and creates nothing.
- **Rate limiting:** throttled per IP and per email with the existing throttler; a 429 has the same
  shape as today's throttled auth calls. The backend picks the limits and states them in its PR.
- Invalid email: the existing validation error shape.
- Shared DTO names: `EmailStatusInput`, `EmailStatusResult`.

### 1.2 Existing endpoints — behaviour mobile relies on (no change expected)
- `POST /v1/auth/otp/request` sends a code whether or not the email has an account.
- `POST /v1/auth/otp/verify` **without** `signup`:
  - existing account → signs in;
  - no (finished) account → `SIGNUP_REQUIRED`, and the code **stays usable**.
- `POST /v1/auth/otp/verify` **with** `signup: { fullName, consent }`:
  - no account → creates it (unchanged);
  - finished account → `409 ACCOUNT_EXISTS` (set 1), kept as the safety net for a race.
- `POST /v1/auth/role` confirms the role after the account is created (unchanged).

### 1.3 The one thing to check: how long the code stays usable
In the new order a new user verifies the code, then reads the account-type screen (role + consent,
with the Terms and Privacy links), types their name, and only then does the app call verify again
with the `signup` block and the **same code**.
- The backend states in its PR how long a code stays usable after a `SIGNUP_REQUIRED` answer.
- If that is under **15 minutes**, extend it for that case only (a code that has already been
  checked as correct for an email with no account), without loosening attempt limits.
- Mobile handles `OTP_EXPIRED` / `OTP_INVALID` at that last step by sending a new code and asking
  for it again, keeping what the user entered.

### 1.4 Mobile flow (for reference)
1. Intro photos (show on a signed-out launch until Skip / Get Started) → email entry.
2. Email → `email/status`.
   - `exists: true` → "You already have an account" under the field with **Sign in** → request
     code → verify without `signup` → in.
   - `exists: false` → request code → verify without `signup` → `SIGNUP_REQUIRED` →
     account-type screen (Talent / Producer or Agency, consent) → name → verify with `signup` →
     `auth/role` → onboarding for that role.
   - `email/status` fails (offline, 429, old server without the route) → the app carries on as
     `exists: false`; the verify answers above still sort the user correctly.
3. Consent versions travel in the `signup` block as today.

---

## Part 2 — producer sign-up and business verification (mobile PR 2) — DRAFT

The backend owns the shared types; where a name below collides with existing code, the backend
picks the final name, lists it in its PR, and mobile follows.

### 2.1 Producer kind
- `ProducerProfile` gains `entityType: "COMPANY" | "INDIVIDUAL"` (additive; existing rows default
  to `COMPANY`, except `companyType: "freelance"` → `INDIVIDUAL`).
- Create/update producer profile inputs accept `entityType`.

### 2.2 Verification kinds (additive to `VerificationKindValues`)
Changed 2026-12-17 (owner): only the national ID is required. Until then a company also needed
`COMMERCIAL_REGISTRY` and `TAX_ID`, and an individual's `PASSPORT` met the ID requirement.

| Kind | Who | Required |
|---|---|---|
| `REPRESENTATIVE_ID` (new, two-sided document) | company | **yes** |
| `COMMERCIAL_REGISTRY` (exists) | company | no |
| `TAX_ID` (new) | company | no (still carries its number when filed) |
| `BUSINESS_LICENSE` (new) | company | no |
| `AGENCY_CREDENTIALS` (new) | company | no |
| `NATIONAL_ID` (exists) | individual producer | **yes** |
| `PASSPORT` (exists) | individual producer | no (never grants or renews) |

- New kinds are document kinds and use the existing document-upload flow
  (`CreateVerificationDocUrlInput` → `CreateVerificationInput`).
- `TAX_ID` also carries the number as text; the backend names the field.
- Whether an individual producer's ID goes through the Didit flow talent uses or a document upload
  is the backend's call; say which in the PR. Mobile shows whichever
  `GET /v1/verifications/me` and the identity config make possible.
- Existing producer kinds (`FILM_SYNDICATE`, `PORTFOLIO_URL`, `REFERENCE`) stay valid for rows
  already filed; whether they still count toward approval is the backend's call, stated in the PR.

### 2.3 Producer verification state (one place the app reads)
- A read the producer app already makes (own producer profile, or a small new
  `GET /v1/verifications/me/summary`) exposes:
  - `state: "NOT_SUBMITTED" | "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED"`;
  - `approvedAt` and `expiresAt` (ISO, null unless approved or expired);
  - `missingKinds: VerificationKind[]` — required kinds not yet filed or rejected. Since
    2026-12-17 at most one: `["REPRESENTATIVE_ID"]` for a company, `["NATIONAL_ID"]` for an
    individual (also when `EXPIRED`: that is what renewing needs).
- `APPROVED` means every required kind for the producer's `entityType` is approved.
- `expiresAt` = `approvedAt` + 12 months. After it, `state` is `EXPIRED`.
- `VerificationView` rows keep the set-1 fields; `EXPIRED` is already a known status.

### 2.4 Publish gate
- Submitting or publishing a project when the producer's state is not `APPROVED`:
  - first project, never approved → the project can be created and submitted for review but does
    not go live; the existing first-project admin review carries it;
  - `EXPIRED` → new projects can't go live. Projects already live stay live and editable.
- A refusal uses a new code `PRODUCER_VERIFICATION_REQUIRED` (409) with
  `params: { state }`. The backend says in its PR exactly which calls return it.
- Notifications: an "approval expires soon" and an "approval expired" notice, `actionRoute`
  `/verify-producer`. Timing is the backend's call.

### 2.5 Admin
- The review screen shows `entityType`, every filed kind with its documents, and approves or
  rejects each kind. Admin repo work is tracked by the backend session.

---

## Not in this contract
- Calendar removal is mobile-only: the app stops calling the calendar endpoints. The backend may
  leave them in place.
- PR 3 (icon motion, Liquid Glass tab bar) is mobile-only.
