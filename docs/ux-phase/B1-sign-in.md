# UX phase B1 — sign-in: reset and verify by code, account type after sign-up

Backend branch `feat/ux-b1-signin`. Extends `docs/round-4/AUTH-CONTRACT.md`; everything not named
here behaves as described there. Error envelope as everywhere (`{ code, title, detail, params? }`,
`VALIDATION_FAILED` is 400). "429 limit" below means `OTP_TOO_MANY_ATTEMPTS` with
`params.retryAfterSeconds`, the existing auth rate-limit answer (Postgres `AuthRateLimit`, one-hour
windows, IPv6 counted per /64).

Everything is additive for app builds already in use: they keep sending `role` on sign-up, the
reset endpoint still takes a link's `{ token, password }` until the last link expires, and no
response key they read is removed or renamed.

## 1. Account codes

One mechanism serves both the password reset and the email verification (`AccountCode`,
`src/modules/auth/account-code/`):

- 6 digits, valid **15 minutes**, **5 attempts** per code, single use.
- **One live code per account and purpose**: a new send replaces the previous code and restarts its
  attempts.
- **Resend cooldown**: `OTP_RESEND_COOLDOWN_SECONDS` (30 s, the login code's) since the last send of
  that purpose; inside it nothing is stored or sent.
- Stored only as `HMAC-SHA256(OTP_HMAC_SECRET, "<purpose>:<userId>:<code>")`, so a stored hash is
  worthless for another account or purpose. `OTP_DEV_FIXED_CODE` applies as it does to login codes
  (never in production).
- Each guarantee is one conditional statement: the cooldown is the `WHERE` of the upsert, an
  attempt is taken (`attempts < 5`) before the comparison, and use is a delete keyed on the stored
  hash, so of two parallel uses of one code exactly one succeeds.
- A code past its expiry or out of attempts is deleted when next checked; the hourly auth sweep
  deletes the rest.
- If the email provider refuses, the code is deleted, so nothing blocks an immediate retry.
- The email is in the account's saved language (Egyptian Arabic or English).

## 2. Password reset by code

### `POST /v1/auth/password/forgot` (public, request unchanged)

`{ email, locale? }` → **204, always, 1 s after the rate limits**, as before. A code (no longer a
link) is emailed to a live, non-admin account that has a password or signs in by email code; the
eligibility rules of AUTH-CONTRACT §2.3 are unchanged. Inside the resend cooldown the answer is
still 204 and nothing new is sent; the code already sent stays valid (a 429 here would reveal that
the address has an account). Limits unchanged: 5 per address and 30 per IP per hour.

### `POST /v1/auth/password/reset` (public)

`{ email, code, newPassword }` → **200 `TokenPair`** (`isNewAccount: false`). `code` accepts
Arabic-Indic digits and surrounding spaces, as `otp/verify` does. Checks, in order:

1. 30 per IP per hour → 429 limit.
2. `newPassword` policy → `400 WEAK_PASSWORD` (AUTH-CONTRACT §3.1). No attempt is spent.
3. The code → **`400 RESET_CODE_INVALID`** for every failure: wrong, expired, used, replaced or
   never sent, out of attempts, unknown address, admin, Apple/Google-only account. One answer on
   purpose, so the endpoint tells nothing about who has an account.
4. The account was deleted after the code was sent → `403 ACCOUNT_LOCKED` (the code is used up).
5. `503 AUTH_BUSY` → the attempt is given back.

On success, in one transaction: the code is used, any link still outstanding is used up, a pending
email-verification code is dropped, the password is stored, the session version moves, and
`emailVerifiedAt` is set if it was null (the code proved the inbox: the takeover guard of
AUTH-CONTRACT §3.4 applies as for a link). Then every session of the account ends and a new one is
issued.

**Links emailed before this release**: `{ token, password }` is still accepted and answers exactly
as AUTH-CONTRACT §2.4 until the link expires (60 minutes after it was sent). No new link is ever
issued, `PASSWORD_RESET_URL_BASE` is no longer read, and `PasswordResetToken` rows are swept as
before. A body that is neither shape is `400 VALIDATION_FAILED`.

**The `on-set.app/reset-password` page** (invite-links Worker) is a static page pointing to the
reset in the app, with no form and no API call; the path is no longer in
`apple-app-site-association` (`docs/referral/LINKS.md`).

## 3. Email verification by code

### `user.emailVerified`

New key on `TokenPair.user` (every token answer) and on `GET /v1/me`; optional in the shared schema,
always sent. `true` when `emailVerifiedAt` is set **or** `User.emailVerificationRequired` is false.
That column (new, default false) is set true only by a **password sign-up made from this release
on**, so every account created before it, and every account created by email code, Apple or
Google, counts as verified. No timestamp is invented for old rows.

The server refuses nothing to an unverified account in this release; the app asks for the code.

### `POST /v1/auth/email/verify/send` (signed in, any mobile account)

No body → **204**: a code was emailed to the account's address. Errors:

| Status | Code | When |
|---|---|---|
| 409 | `EMAIL_ALREADY_VERIFIED` | `emailVerified` is already true; nothing sent |
| 429 | `OTP_RESEND_COOLDOWN` (`retryAfterSeconds`) | inside the resend cooldown; spends no hourly budget |
| 429 | limit | 5 sends per account and 30 per IP per hour |
| 401 / 403 | — / `ACCOUNT_SUSPENDED` | no session; a suspended account (a write) |
| 5xx | — | the email provider refused (nothing kept; retry at once) |

### `POST /v1/auth/email/verify` (signed in)

`{ code }` → **200 `{ "emailVerified": true }`**. An account that already counts as verified gets
the same answer without the code being looked at. Errors:

| Status | Code | When |
|---|---|---|
| 400 | `OTP_INVALID` | wrong code (an attempt is spent) |
| 400 | `OTP_EXPIRED` | no live code: expired, used, replaced or never sent |
| 429 | `OTP_TOO_MANY_ATTEMPTS` (no `retryAfterSeconds`) | the code's 5 attempts are spent; it is deleted |
| 429 | limit | 30 checks per IP per hour |
| 400 / 401 / 403 | `VALIDATION_FAILED` / — / `ACCOUNT_SUSPENDED` | |

Success sets `emailVerifiedAt`, keeps the password and the sessions, and unlinks any Apple/Google
identity whose email the provider did not vouch for (the first-proof rule of AUTH-CONTRACT §3.4).

## 4. Account type after sign-up

### Accounts with no type yet

- `POST /v1/auth/password/signup`: `role` is optional. Without it the account is created with no
  type; `referralCode` and `deviceId` are then ignored (they go on the account-type call). With it,
  nothing changes.
- `POST /v1/auth/apple` / `google` with `intent: "signup"`: `role` is optional too; `consent` is
  still required to create an account (`400 VALIDATION_FAILED`, `params.field: "consent"`).
- `otp/verify` always created accounts without a type; unchanged.
- "No type" means: not an admin, `roleConfirmedAt` null, and no live profile of its role. Such an
  account's `user.role` is the placeholder `TALENT` and `user.roleConfirmed` is **false**;
  `roleConfirmed` is true for every other account (including an old one that has a profile but no
  recorded confirmation).
- Its access tokens carry the claim `tp: true` (recomputed from the database at every issue and
  refresh). With it, **every route scoped TALENT or PRODUCER, and every route whose `@Roles`
  names TALENT or PRODUCER, answers `403 ACCOUNT_TYPE_REQUIRED`**. `AUTH`-scoped routes without
  such a `@Roles` stay open (`/v1/auth/*`, `/v1/me` and its sub-routes, devices, notifications), and
  on public routes the account counts as signed out.

### `POST /v1/auth/account-type` (signed in)

`{ type: "TALENT" | "PRODUCER" | "GUARDIAN", referralCode?, deviceId? }` → **200 `TokenPair`**
(no `isNewAccount`) with a fresh session; every other refresh token of the account is revoked, as on
`POST /v1/auth/role`. The old access token still carries `tp` until it expires.

- Sets the type once, with the same write as `POST /v1/auth/role`: role confirmed, `accountType`
  `ADULT_TALENT` / `AGENT_CLIENT`, and for TALENT the referral check and seat (same rules, codes and
  per-IP bucket; PRODUCER ignores a code). Profiles are created later by the profile endpoints.
- The same type again → 200, nothing written twice (no second referral seat).
- `409 ACCOUNT_TYPE_ALREADY_SET`, `params.type` = the account's current type, for a different type.
  Of two parallel calls with different types exactly one wins and the other gets this.
- `403 ACCOUNT_TYPE_UNAVAILABLE`, `params.type: "GUARDIAN"`: not offered yet; nothing changes.
- TALENT: `400 REFERRAL_CODE_REQUIRED`, `400 REFERRAL_CODE_INVALID`, `400 EMAIL_NOT_ALLOWED`,
  429 limit, exactly as `POST /v1/auth/role`; a refusal writes nothing.
- `400 VALIDATION_FAILED`, 401, `403 ACCOUNT_SUSPENDED`.
- Route backstop (`@Throttle`, production only): 20 per IP per hour.

`POST /v1/auth/role` is unchanged and also works on an account with no type.

## 5. Sign-up ticks

- Terms and privacy: the existing required `consent { termsVersion, privacyVersion, locale }`.
- Age confirmation: optional `consent.ageConfirmationVersion` on every sign-up consent block
  (`password/signup`, Apple/Google sign-up, `otp/verify`'s `signup.consent`). Known versions:
  `SIGNUP_AGE_CONFIRMATION_VERSIONS` in `src/shared/constants/legal.ts` (`"2026-12-21"`). Stored as
  a `UserConsent` row of the new kind `SIGNUP_AGE_CONFIRMATION`, in the same write as the account.
  An unknown version is `400 CONSENT_VERSION_UNKNOWN`; leaving it out stores nothing extra.

## 6. `GET /v1/me` (signed in, any mobile account)

200 with the same object as `TokenPair.user`, read from the database at request time:
`{ id, role, roleConfirmed, locale, fullName, email, emailVerified }`. 401 without a session.

## 7. New error codes

| Code | Status | `params` |
|---|---|---|
| `RESET_CODE_INVALID` | 400 | — |
| `EMAIL_ALREADY_VERIFIED` | 409 | — |
| `ACCOUNT_TYPE_REQUIRED` | 403 | — |
| `ACCOUNT_TYPE_ALREADY_SET` | 409 | `type` |
| `ACCOUNT_TYPE_UNAVAILABLE` | 403 | `type` |

## 8. Data

Migration `20261221100000_ux_b1_signin` (additive; its header says how to reverse it):

- `enum AccountCodePurpose { PASSWORD_RESET EMAIL_VERIFICATION }`;
- `AccountCode` (`userId` → `User` cascade, `purpose`, `codeHash`, `attempts`, `expiresAt`,
  `lastSentAt`, `createdAt`; primary key `(userId, purpose)`; index `expiresAt`);
- `User.emailVerificationRequired BOOLEAN NOT NULL DEFAULT false` (no backfill);
- `ConsentDoc` gains `SIGNUP_AGE_CONFIRMATION`.

`PasswordResetToken` stays until the links it holds have expired; a later cleanup can drop it.
