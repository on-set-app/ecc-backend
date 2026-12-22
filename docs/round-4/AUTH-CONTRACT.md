# Round 4 — email + password, Apple and Google sign-in: backend contract

Owner: Mario. Brief approved 2026-12-17. Backend branch `feat/r4-password-social-auth`.

This is the final shape the API answers. The mobile app and the `on-set.app` reset page (the
invite-links Worker, built on its own branch) code against it. Error envelope and conventions are as
in `SET1-CONTRACT.md` (`code` + `params`; `VALIDATION_FAILED` is 400). Everything is additive: the
email-code endpoints (`email/status`, `otp/request`, `otp/verify`, `role`, `refresh`, `logout`) keep
their requests and answers; the only change to their answers is the new `user.fullName` and
`user.email` fields.
(Security review: `otp/verify`'s first proof of an address and a reset now also end sessions that
were in flight, 3.4 and 3.10; such a session's `refresh` answers 401 as any ended session does.)

> **UX phase B1** (`docs/ux-phase/B1-sign-in.md`) changes parts of this contract: "Forgot
> password" emails a 6-digit code instead of a link (2.3, 2.4, 3.3, 7.1, 7.4), sign-up may leave
> `role` out and choose the type later (2.1, 2.5), and the email of a password sign-up can be
> verified by code. Where the two differ, the B1 document wins.

## Owner decisions this rests on

| | Decision |
|---|---|
| a | The reset email links to `${PASSWORD_RESET_URL_BASE}?token=<token>`; the base defaults to `https://on-set.app/reset-password` (the universal link / App Link opens the app, the Worker page is the fallback). **Superseded by UX phase B1:** the email carries a 6-digit code. |
| b | Password: 8–128 characters (counted as characters), not only whitespace, no breach check. |
| c | Apple/Google with a provider-verified email that matches an account links silently. **Narrowed by the security review (§3.6):** only an email the provider vouches for is used at all — for Google, `email_verified` on an `@gmail.com` address or on a Workspace account whose `hd` is the address's domain. |
| d | Password sign-ups store `emailVerifiedAt = null`. |
| — | Every email-code endpoint stays as it is. Email-code users set a password through Forgot password. |
| — | Sign-ups reuse the referral rules of `POST /v1/auth/role` exactly. |

---

## 1. The token answer (`TokenPair`)

Every endpoint below that signs in answers the same `TokenPair` as `otp/verify`:

```jsonc
{
  "accessToken": "…",
  "refreshToken": "…",
  "expiresIn": 900,
  "user": {
    "id": "ck…",
    "role": "TALENT",            // TALENT | PRODUCER
    "roleConfirmed": true,
    "locale": "en",              // en | ar
    "fullName": "Mona Zaki",     // NEW: string | null
    "email": "mona@example.com"  // NEW: string | null
  },
  "isNewAccount": true           // see below
}
```

- **`user.fullName`** (new, `string | null`) is on **every** token answer: `otp/verify`, `refresh`,
  `role`, and the six new endpoints (and the admin back-office login). It is built in one place
  (`toTokenUser` in `auth.service.ts`). `null` means the name step was not done: the app shows the
  name step when `fullName` is `null`, whatever the endpoint.
- **`user.email`** (new, `string | null`) is on **every** token answer too, built in the same
  place: the account's sign-in address **as stored** (trimmed and lower-cased, whatever case the
  user typed), or `null` for a phone-only account (pre-email accounts that never added one).
- **`refresh` and `role` read the user row from the database** on every call (not from the
  token's claims), so a name set with `PATCH /v1/me` shows in `user.fullName` on the very next
  `refresh`, and an address or role change shows the same way.
- **`isNewAccount`** (existing, optional boolean) is `true` only when **this call created the
  account**, `false` otherwise (a sign-in, a sign-up that became a sign-in, an Apple/Google link, a
  reset). Sent by `otp/verify`, `password/signup`, `password/login`, `password/reset`, `apple` and
  `google`. Absent on `role` and `refresh`. The app decides the name step from `user.fullName`, not
  from this flag. There is no `isNewUser`.
- Every account these endpoints create has its role confirmed in the same write:
  **`user.roleConfirmed: true`** (the app does not call `POST /v1/auth/role` afterwards).

---

## 2. Endpoints

All are `@Public()`, JSON, under `/v1/auth`. "429" everywhere below is the existing
`OTP_TOO_MANY_ATTEMPTS` with `params.retryAfterSeconds`, as `otp/request` answers it.

| Method + path | Request | Success | Errors (status `code`) |
|---|---|---|---|
| `POST /v1/auth/password/signup` | `{ email, password, role: "TALENT"\|"PRODUCER", referralCode?, deviceId?, consent: { termsVersion, privacyVersion, locale } }` | 200 `TokenPair`, `isNewAccount: true`, `fullName: null` | 409 `EMAIL_IN_USE`; 400 `WEAK_PASSWORD`; 400 `REFERRAL_CODE_REQUIRED`; 400 `REFERRAL_CODE_INVALID`; 400 `EMAIL_NOT_ALLOWED`; 400 `CONSENT_VERSION_UNKNOWN`; 400 `VALIDATION_FAILED`; 503 `AUTH_BUSY`; 429 |
| `POST /v1/auth/password/login` | `{ email, password }` | 200 `TokenPair`, `isNewAccount: false` | 401 `INVALID_CREDENTIALS`; 403 `ACCOUNT_LOCKED`; 400 `VALIDATION_FAILED`; 503 `AUTH_BUSY`; 429 |
| `POST /v1/auth/password/forgot` | `{ email, locale?: "en"\|"ar" }` | 204, always, after about 1 s | 400 `VALIDATION_FAILED`; 429 |
| `POST /v1/auth/password/reset` | `{ token, password }` | 200 `TokenPair`, `isNewAccount: false` | 400 `RESET_TOKEN_INVALID`; 400 `RESET_TOKEN_EXPIRED`; 400 `WEAK_PASSWORD`; 403 `ACCOUNT_LOCKED`; 400 `VALIDATION_FAILED`; 503 `AUTH_BUSY`; 429 |
| `POST /v1/auth/apple` | `{ identityToken, rawNonce, fullName?: { givenName?, familyName? } \| string, intent: "signup"\|"signin", role?, referralCode?, deviceId?, consent? }` | 200 `TokenPair` (`isNewAccount` true only when created) | 401 `SOCIAL_TOKEN_INVALID`; 409 `SOCIAL_EMAIL_UNVERIFIED`; 404 `ACCOUNT_NOT_FOUND`; 409 `EMAIL_IN_USE`; 403 `ACCOUNT_LOCKED`; 400 `VALIDATION_FAILED`; 400 `REFERRAL_CODE_REQUIRED` / `REFERRAL_CODE_INVALID` / `EMAIL_NOT_ALLOWED`; 400 `CONSENT_VERSION_UNKNOWN`; 503 `AUTH_PROVIDER_NOT_CONFIGURED`; 503 `AUTH_PROVIDER_UNAVAILABLE`; 429 |
| `POST /v1/auth/google` | `{ idToken, rawNonce?, intent, role?, referralCode?, deviceId?, consent? }` | as Apple | as Apple |
| `PATCH /v1/me` (authenticated) | `{ fullName }` | 200 `{ fullName }` (the stored value) | 400 `VALIDATION_FAILED`; 401; 403 `ACCOUNT_SUSPENDED` |

### 2.1 `POST /v1/auth/password/signup`

UX phase B1: `role` is optional; without it the account has no type until
`POST /v1/auth/account-type`, and it is asked to verify its email (B1 §3, §4).

- `email` is trimmed and lower-cased (the `LoginEmail` rule of the code door).
- **Any** existing row with that email answers **409 `EMAIL_IN_USE`**: a finished account, a
  half-made email-code row, an Apple/Google account, a deleted (locked) account, an admin. The app
  offers "Sign in" / "Forgot password".
- Creates in **one** transaction: the user (`emailVerifiedAt = null`, `passwordHash`, `locale` =
  `consent.locale`, `fullName = null`), its TERMS + PRIVACY consent, then the role write of
  `POST /v1/auth/role` (role confirmed, `accountType` `ADULT_TALENT` / `AGENT_CLIENT`) with its
  referral check. A refused referral code leaves **nothing** behind, so the same email can retry.
- **Referral rules = `POST /v1/auth/role` exactly**, same codes, same `params`/`details`:
  - `400 REFERRAL_CODE_REQUIRED` — role TALENT, switch on, no code;
  - `400 REFERRAL_CODE_INVALID` — `params` and `details` `{ reason, pausedMessage? }` with the same
    `reason` values (`NOT_FOUND`, `USED_UP`, `PAUSED`, …);
  - `400 EMAIL_NOT_ALLOWED` — disposable email domain;
  - PRODUCER never needs a code (any code sent is ignored);
  - invalid-code attempts count against the same per-IP bucket as `/auth/role`.
- Answer: `user.roleConfirmed: true`, `user.fullName: null`, `isNewAccount: true`. Next screen: the
  name step (`PATCH /v1/me`), then the profile.

### 2.2 `POST /v1/auth/password/login`

- **One answer for every failure: `401 INVALID_CREDENTIALS`**, same body (`title`, `detail`, no
  `params`), for: an unknown email, a wrong password, **an account that has no password** (Apple /
  Google only, or email code only), and an admin's email. Each runs a real scrypt verify (against a
  dummy hash when there is no stored one), so timing does not tell them apart either. The answer
  never says whether an address is registered or how it signs in. `PASSWORD_NOT_SET` does not
  exist.
- **App copy for `INVALID_CREDENTIALS`** should point to both ways out, e.g. "Wrong email or
  password. Forgot your password? Or sign in with Apple / Google if that's how you signed up."
  (Forgot password works for email-code accounts too; see 2.3.)
- A deleted (locked) account answers `403 ACCOUNT_LOCKED` **only to its correct password** (as the
  code door names the lock only after a correct code); otherwise 401.
- A suspended account signs in (as on the code door); its writes then answer
  `403 ACCOUNT_SUSPENDED`.
- **The failed-login budget (3.7) is taken before the password is checked**, atomically, and given
  back when the attempt was not a failure (right password, locked account, `AUTH_BUSY`). A burst
  of parallel attempts on one address therefore checks at most 10 passwords; the rest answer 429.
- **A reset that commits while a login is checking the old password wins**: the session is issued
  only at the session version read together with the password hash (3.10), else the login answers
  `401 INVALID_CREDENTIALS` (that password is no longer the account's).
- `503 AUTH_BUSY` (new): too many password checks are queued on this server instance (3.2). Nothing
  was checked and nothing counted; the app retries after a moment.
- Answer: `isNewAccount: false`.

### 2.3 `POST /v1/auth/password/forgot`

UX phase B1: a 6-digit code is sent instead of a link, with a silent resend cooldown (B1 §2).

- **Always 204**, whatever the address, so it never tells who has an account.
- A link is sent only to a live, non-admin account that **has a password or signs in by email
  code**. Nothing is sent (still 204) for: no account, an admin, a deleted account, an account that
  signs in only with Apple/Google.
  - "Signs in by email code" = no linked Apple/Google identity, or the address was proven (by a code)
    before the first identity was linked. An account created by Apple/Google counts as Apple/Google
    only.
- The email is in the **account's own language** (`User.locale`); `locale` from the request is used
  only when the account has none (as `otp/request`).
- If the email provider refuses, the API still answers 204 and the unsent link is dropped (asking
  again sends a new one).
- **The answer takes the same time for every address** (security review): after the rate limits
  (a 429 says nothing about the account), the 204 comes **1 s** later, never sooner or later. The
  lookup, the token insert and the email run meanwhile and normally finish well within it; if the
  email provider is slower, sending carries on after the answer and a failure is logged (redacted
  address only). Note for the Cloud Run deploy (`cpu_idle = true`): work still running after the
  answer may get little CPU until the instance's next request, so such a slow email can arrive
  late; at the provider's usual latency everything finishes before the answer.

### 2.4 `POST /v1/auth/password/reset`

UX phase B1: the new shape is `{ email, code, newPassword }` (B1 §2). The `{ token, password }`
shape below is kept only for links emailed before B1, until they expire.

- `token` is the link's `token` query value, passed unchanged.
- Order of checks: the link first (so a dead link is said before the user retypes a password), then
  the password.
  - `400 RESET_TOKEN_INVALID` — unknown token, already used, superseded (see below), or an admin's.
  - `400 RESET_TOKEN_EXPIRED` — the token exists, is unused, and is past its 60 minutes.
    (A day after expiry the hourly sweep deletes it; it then answers `RESET_TOKEN_INVALID`.)
  - `400 WEAK_PASSWORD` — as 3.1. The link stays usable.
  - `403 ACCOUNT_LOCKED` — the account was deleted; the link is used up, nothing else changes.
- On success, in one transaction: the link is used (single use: of two parallel resets with one
  link exactly one wins, the other gets `RESET_TOKEN_INVALID`), **every other outstanding link of
  the account is used up too**, the new password is stored, the account's **session version**
  moves (3.10), and `emailVerifiedAt` is set if it was null (the link proved the inbox; that first
  proof also unlinks any Apple/Google identity whose email the provider did not vouch for, 3.4).
  Then **every session of the account ends** (all refresh tokens revoked and their access tokens
  refused from the next request), and a new session is issued. A refresh or login that was in
  flight when the reset committed cannot leave a session behind (3.10): its old refresh token
  answers `401 REFRESH_TOKEN_REUSED` or `401 REFRESH_TOKEN_INVALID`, its access token `401`.
- Answer: **200** `TokenPair`, `isNewAccount: false`. The Worker page treats any 2xx as success
  and ignores the body; the app signs in with it.

### 2.5 `POST /v1/auth/apple` and `POST /v1/auth/google`

The server verifies the token (§4), then finds the account:

1. **By the linked identity** (provider + `sub`). The email plays no part. → sign in.
2. Else the token **must carry an email the provider vouches for** (3.6). If it carries none, or
   one the provider does not vouch for → **409 `SOCIAL_EMAIL_UNVERIFIED`**, for both intents,
   before any account is looked up: nothing is linked or created, and the answer says nothing
   about the address. **App:** "We couldn't confirm your email with Apple/Google. Continue with
   your email instead." and take the user to the email sign-in (code or password).
3. **By that email**, never an admin → **link silently** (decision c) and sign in. See the
   takeover guard (§3.4).
4. Else nobody:
   - `intent: "signin"` → **404 `ACCOUNT_NOT_FOUND`**;
   - `intent: "signup"` → if the address is an admin's → **409 `EMAIL_IN_USE`**; if `role` or
     `consent` is missing → **400 `VALIDATION_FAILED`** (`params.field: "role"` / `"consent"`)
     (UX phase B1: only `consent` is required; without `role` the account has no type yet);
     otherwise the account is created exactly as 2.1 (same transaction, consent, role confirmed,
     referral rules and errors), with `emailVerifiedAt = now` (the provider proved the address), no
     password, and the identity linked. `isNewAccount: true`.

- **`intent: "signup"` on an existing account signs in** (step 1 or 3) and **ignores** `role`,
  `referralCode` and `consent`.
- **Signing in or linking never changes the account's `role`, `accountType`, referral attachment or
  `fullName`.** The one exception: **Apple's first-time name fills `fullName` when it is `null`**
  (Apple sends the name to the app only on the very first authorisation; the app forwards it as
  `fullName.givenName` / `familyName`, or as one string already joined, which build 21 sends
  (2026-12-22); either way it is cleaned with the same `SafeNameField(2, 120)` rule and dropped if
  unusable). Google never sets the name.
- **Apple "Hide My Email"**: a relay address (`…@privaterelay.appleid.com`) never matches a round-3
  account created with the person's real address, so `intent: "signin"` answers
  **404 `ACCOUNT_NOT_FOUND`**. The app then suggests "Sign in with your email code" or
  "Forgot password" for the existing account (and the user can link Apple later by signing in with
  Apple while sharing the real address, or not at all).
- A deleted account found by 1 or 3 answers **403 `ACCOUNT_LOCKED`** and nothing is linked.
- A suspended account signs in (writes then answer `ACCOUNT_SUSPENDED`).

### 2.6 `PATCH /v1/me` — the name step

- Body `{ fullName }`, validated with **`SafeNameField(2, 120)`**: the exact rule of `otp/verify`'s
  `signup.fullName` (invisible / bidi-control characters stripped, trimmed, 2–120 characters), and
  stored as it comes out, with no further checks.
- Answers `200 { "fullName": "<stored value>" }`, like `PATCH /v1/me/locale` answers `{ locale }`.
- Authenticated; a suspended account is refused (`403 ACCOUNT_SUSPENDED`), as every write.
- The password and Apple/Google sign-ups take no name (Apple's first-time name aside), so the app
  sends it here. The email-code sign-up keeps sending it in `otp/verify`'s `signup` block. Nothing
  else sets `User.fullName` for new sign-ups.

---

## 3. Rules

### 3.1 Password policy

- **8 to 128 characters**, counted as Unicode characters (code points) after NFKC normalisation —
  not bytes, not UTF-16 units. 128 Arabic letters or 128 emoji are accepted.
- Not only whitespace. No other composition rule, no breach check (decision b).
- The password is NFKC-normalised before the check, the hash and every verify (the same password
  typed on two keyboards is the same password); it is not trimmed or case-folded.
- Breaking the policy answers **`400 WEAK_PASSWORD`** with
  `params: { reason: "TOO_SHORT" | "TOO_LONG" | "BLANK", minLength: 8, maxLength: 128 }`.
  **An over-long password (> 128) is `WEAK_PASSWORD` with `reason: "TOO_LONG"`, never
  `VALIDATION_FAILED`.** The Worker page checks 8 and 128 locally and needs only the 4xx + `code`.
- Login does not apply the policy (an old or wrong password is simply wrong).

### 3.2 Hashing

- The existing scrypt helper, shared with the admin back-office: `src/common/crypto/password.ts`
  (moved unchanged from `src/modules/admin/auth/password.ts`). scrypt N=2^16, r=8, p=2, 16-byte
  salt, 32-byte key; the stored string carries its parameters (`scrypt$N$r$p$salt$hash`).
- **scrypt has no 72-byte truncation** (bcrypt has one; bcrypt is not used). Every byte of a
  128-character password counts.
- Each hash takes 64 MiB; at most **2** run at once per API instance (512 MiB instances); the rest
  wait their turn — **at most 32 waiting, each for at most 5 s**. Past either bound the request
  answers **`503 AUTH_BUSY`** at once (login, sign-up, reset) instead of queueing without bound;
  nothing was checked or written and a login's failure budget is given back. The app shows "Busy,
  try again in a moment" and lets the user retry.

### 3.3 Reset token and link

UX phase B1: no new links are issued (`PASSWORD_RESET_URL_BASE` is no longer read); the rules
below apply only to links emailed before it, until they expire. Reset codes: B1 §1.

- Token: **32 random bytes, base64url (RFC 4648 §5) without padding — exactly 43 characters of
  `[A-Za-z0-9_-]`, never `+`, `/` or `=`.** It passes the Worker page's filter
  (`[A-Za-z0-9-_.~]{16,256}`) unchanged.
- Stored only as its **SHA-256 (lowercase hex)** in `PasswordResetToken.tokenHash`. Lifetime 60
  minutes, single use; a successful reset uses up every other link of the account.
- The email link is **exactly `${PASSWORD_RESET_URL_BASE}?token=<token>`**, by default
  `https://on-set.app/reset-password?token=<token>`. The base must not carry a query string or
  fragment (the API refuses to boot), and must not be `http://` in production.
- The link is https on purpose: **many email clients (Gmail in particular) do not make
  custom-scheme links such as `onset://…` clickable.** The https link opens the app through the
  universal link / App Link when installed, else the Worker page, whose "Open in the app" button
  uses `onset://auth/reset-password?token=<token>`.
- **`PASSWORD_RESET_URL_BASE` may be set to `onset://auth/reset-password`** if the owner wants the
  custom scheme before universal links are live (accepting that some mail apps will not make the
  link clickable).
- The reset email is in Egyptian Arabic or English (account locale), same layout and voice as the
  login-code email: button, expiry ("works once, expires in 60 minutes"), "ignore it safely",
  plain-text fallback link, "we never ask for your password".

### 3.4 Pre-account-takeover guard

Someone could sign up with a password on an address they do not own (decision d leaves it
unproven) and wait for the owner. So the **first proof of the address** wins:

- **Apple/Google link** (step 3 of 2.5) to an account whose `emailVerifiedAt` is `null`: the
  password is **cleared**, `emailVerifiedAt` is set, and **every session of the account ends**,
  before signing the provider's user in.
- **Email code** (`otp/verify`) on an account whose `emailVerifiedAt` is `null`: the same
  (password cleared, sessions ended) — whether or not it had a password. Consequence for a genuine
  password sign-up that later uses an email code before ever proving the address: they set a new
  password with Forgot password, and their other devices sign in again.
- **Reset** proves the address too (it sets the new password and ends every session).
- **Defence in depth (security review)**: wherever `emailVerifiedAt` goes from `null` to set (the
  three cases above), the same write also **unlinks every Apple/Google identity whose email the
  provider did not vouch for** and moves the session version (3.10), so nothing attached while the
  address was unproven survives its first proof. (New unvouched identities cannot be made any more,
  2.5 step 2; this covers any that exist.)
- Linking to an account whose address **was** proven keeps its password and sessions.

### 3.5 Admins, deleted and suspended accounts

| | password/login | password/forgot | password/reset | apple / google | password/signup |
|---|---|---|---|---|---|
| **Admin** | 401 `INVALID_CREDENTIALS` (dummy verify; admins sign in on the back office) | 204, nothing sent | `RESET_TOKEN_INVALID` (no link is ever made) | never found or linked: signin 404, signup 409 `EMAIL_IN_USE` (an unvouched email: 409 `SOCIAL_EMAIL_UNVERIFIED` first) | 409 `EMAIL_IN_USE` |
| **Deleted** (locked) | 403 `ACCOUNT_LOCKED` to its right password, else 401 | 204, nothing sent | link used up, 403 `ACCOUNT_LOCKED` | 403 `ACCOUNT_LOCKED`, nothing linked | 409 `EMAIL_IN_USE` |
| **Suspended** | signs in | sends the link | sets the password, signs in | signs in | 409 `EMAIL_IN_USE` |

As on the code door: a deleted account is named locked only to someone who proved they hold the
credential; a suspended account signs in and reads, every write answers `ACCOUNT_SUSPENDED`.

### 3.6 Unverified provider email (security refinement of decision c)

Only an email the provider **vouches for** is used to find, link or create an account:

- **Apple**: `email_verified` `true` or `"true"` (unchanged).
- **Google**: `email_verified` boolean `true` **and** either the address ends in `@gmail.com`, or
  the token's `hd` (Google Workspace hosted domain) equals the address's domain (compared without
  case). This is Google's own guidance: `email_verified` is authoritative only where Google owns
  the mailbox. A consumer Google account registered on any other address (for example
  `mona@outlook.com`) only proves that address was verified once, not that this person holds it
  now, so it counts as unverified.

An unvouched email (or none at all) on a token with no linked identity answers **409
`SOCIAL_EMAIL_UNVERIFIED`** for both intents: no lookup, no link, no account
(an account made from it would keep the squatter's identity after the real owner proved the
address). **Consumer Google accounts with a non-Gmail address use email (code or password) or
Apple sign-in.** An identity that is already linked keeps signing in by `sub` (step 1), and its
stored "vouched for" flag is never downgraded.

### 3.7 Rate limits

In Postgres (`AuthRateLimit`, the machinery of `otp/request`), one-hour windows, 429
`OTP_TOO_MANY_ATTEMPTS` with `retryAfterSeconds`. IPv6 is counted per /64.

| Endpoint | Per email | Per IP |
|---|---|---|
| `password/signup` | — (409 on any used email) | 30 / h |
| `password/login` | 10 **failed** logins / h; once spent, even the right password is refused until the window ends. Each attempt takes its slot before the password check and gives it back unless it failed, so parallel attempts check at most 10 passwords | 60 / h |
| `password/forgot` | 5 / h | 30 / h |
| `password/reset` | — | 30 / h |
| `apple`, `google` | — | 60 / h (together) |

UX phase B1 adds the email-verification limits (5 sends per account, 30 sends and 30 checks per IP,
per hour; 10 sends per account per 24 hours), a resend cooldown on reset and verification codes,
and a wrong-code budget per address shared by the login, reset and verification codes (10 per hour,
20 per 24 hours; B1 §1, §3).

Each route also has the API's `@Throttle` backstop (60 / h per IP, production only). The client IP
is the trusted `x-onset-client-ip` header when it comes with the right `x-onset-proxy-secret`
(`PROXY_SHARED_SECRET`), else the connection address.

### 3.8 Logging

Passwords, reset tokens and links, identity tokens, ID tokens and nonces are never logged (the
request logger redacts `password`, `token`, `identityToken`, `idToken`, `rawNonce`); email
addresses only in redacted form. In development the log email adapter logs that a reset link was
sent, not the link.

### 3.9 `email/status` is unchanged

`exists` keeps its round-3 meaning (a finished account — live profile of its role — or an admin).
An account made by a password or Apple/Google sign-up that has not created its profile yet
answers `exists: false`, while `password/signup` on that address answers `EMAIL_IN_USE`.

### 3.10 Ending sessions: the session version

`User.sessionVersion` (new, integer, 0 by default) moves in the same transaction that changes the
password on a reset, or proves the address for the first time (3.4). Every access and refresh token
carries the version it was minted at (claim `sv`; a token from before this change has none and
reads as 0).

- **Refresh** (`POST /v1/auth/refresh`, and the admin back-office's): one transaction holds the
  user row (`FOR SHARE`), checks the presented token, checks its `sv` against the current version,
  and stores the next pair. A version-changing write therefore lands entirely before the rotation
  (the token is refused: `401 REFRESH_TOKEN_INVALID`, its family revoked) or entirely after it (the
  new pair is stale and is revoked with the rest). A rotation in flight cannot outlive a reset.
- **Login**: the pair is issued only at the version read with the password hash (2.2).
- **Every pair** is stamped with the version read under the same row lock as its refresh row's
  insert.
- **Access tokens**: the access guard already reads the account's status each request (cached in
  process for 10 s); the status now carries the version and a token whose `sv` is lower is refused
  with `401 UNAUTHORIZED`. On the instance that ran the reset this is immediate; another API
  instance may accept an older access token for up to those 10 s (the family revocation of 2.4
  usually stops it sooner). A newer token than the cached status is always accepted.

The app needs no change: an old session simply gets a 401 and signs in again.

---

## 4. Apple / Google token verification

- Signature with the provider's published keys (**RS256 only**), `iss`, `aud` ∈ the configured
  client ids, `exp` and `iat` (60 s clock skew, at most 1 h old), non-empty `sub`.
  - Apple: `iss` `https://appleid.apple.com`, keys `https://appleid.apple.com/auth/keys`,
    `aud` ∈ `APPLE_CLIENT_IDS`.
  - Google: `iss` `https://accounts.google.com` or `accounts.google.com`, keys
    `https://www.googleapis.com/oauth2/v3/certs`, `aud` ∈ `GOOGLE_CLIENT_IDS`.
- **Nonce.**
  - Apple: **required**. The app generates a random `rawNonce`, passes **SHA-256(rawNonce) as
    lowercase hex** to Apple as the request nonce, and sends `rawNonce` to the API; the token's
    `nonce` must equal that hash.
  - Google: **checked when the app sends `rawNonce`.** The token must then carry a `nonce` equal to
    SHA-256(rawNonce) as lowercase hex (the app passes the hash to Google, as for Apple). A token
    whose `nonce` equals the raw value is refused: the token is readable, so accepting that would
    allow replay.
  - Google without `rawNonce`: a `nonce` in the token is not checked (2026-12-22). Google Sign-In
    for iOS (GoogleSignIn 10, through AppAuth) puts a random nonce of its own in every token when
    the app passes none, and the app never sees it, so refusing such tokens refused every iPhone
    sign-in. Signature, `iss`, `aud`, `exp`, `iat` age and the email rule still apply. What this
    gives up: without `rawNonce`, a token is not tied to one sign-in attempt, so someone who
    obtained a user's unexpired Google ID token for this app (at most an hour old) could sign in
    with it. Sending `rawNonce` (with its hash passed to Google) restores that tie.
  - Any mismatch: `401 SOCIAL_TOKEN_INVALID` `params.reason: "NONCE_MISMATCH"`.
- Other failures: `401 SOCIAL_TOKEN_INVALID` with `params.reason` `"EXPIRED"` (past `exp`) or
  `"INVALID"` (anything else: bad signature, unknown key, wrong `aud`/`iss`, not a JWT).
- **Email.** The verified identity carries the email (trimmed, lower-cased) and whether the
  provider vouches for it — for Google, by the `@gmail.com` / `hd` rule of 3.6.
- **Key caching** (per instance, in memory): fetched on first use, refetched after 1 h; a token
  naming a key id the cache lacks refetches once (a rotated-in key), but not within 60 s of the
  last fetch (made-up key ids cannot force a fetch per request); parallel fetches share one
  request; if a refetch fails the cached keys keep serving. With no keys at all and the provider
  unreachable: `503 AUTH_PROVIDER_UNAVAILABLE` (retry later). Fetch timeout 5 s.
- **Outage backoff** (security review): after a failed fetch, that key set is **not fetched again
  for 60 s**. Meanwhile sign-ins answer at once — from the cached keys if there are any, else
  `503 AUTH_PROVIDER_UNAVAILABLE` (also for a token naming an unknown key) — instead of each
  waiting out the 5 s timeout. The first successful fetch after the 60 s clears it.
- **Not configured**: with `APPLE_CLIENT_IDS` (or `GOOGLE_CLIENT_IDS`) unset or empty, that endpoint
  answers **`503 AUTH_PROVIDER_NOT_CONFIGURED`** `params.provider: "APPLE" | "GOOGLE"` and verifies
  nothing. **The API boots normally with both unset.** The app can hide the button on 503.

---

## 5. Error codes

| Code | Status | When | `params` |
|---|---|---|---|
| `EMAIL_IN_USE` | 409 | password sign-up on any used email; Apple/Google sign-up on an admin's address | — |
| `WEAK_PASSWORD` | 400 | new password breaks 3.1 (signup, reset) | `reason` (`TOO_SHORT`\|`TOO_LONG`\|`BLANK`), `minLength: 8`, `maxLength: 128` |
| `INVALID_CREDENTIALS` | 401 | password login: unknown email, wrong password, account with no password, admin | — |
| `ACCOUNT_NOT_FOUND` | 404 | Apple/Google `intent: "signin"` with a vouched-for email and no account to sign in (incl. a relay email) | — |
| `SOCIAL_EMAIL_UNVERIFIED` (new) | 409 | Apple/Google, no linked identity, and the token has no email the provider vouches for (3.6), either intent. App: send the user to email sign-in | — |
| `RESET_TOKEN_INVALID` | 400 | reset link unknown, used, superseded, or an admin's | — |
| `RESET_TOKEN_EXPIRED` | 400 | reset link unused but past its 60 minutes | — |
| `SOCIAL_TOKEN_INVALID` | 401 | Apple/Google token failed verification | `reason` (`EXPIRED`\|`NONCE_MISMATCH`\|`INVALID`) |
| `AUTH_PROVIDER_NOT_CONFIGURED` | 503 | that provider's client ids are not set on the server | `provider` (`APPLE`\|`GOOGLE`) |
| `AUTH_PROVIDER_UNAVAILABLE` | 503 | the provider's keys could not be fetched (and none cached), or a fetch failed less than 60 s ago | — |
| `AUTH_BUSY` (new) | 503 | password login, sign-up or reset while too many password checks are queued on the instance (3.2). App: "busy, try again in a moment" | — |
| `ACCOUNT_LOCKED` (existing) | 403 | deleted account (see 3.5) | — |
| `REFERRAL_CODE_REQUIRED` (existing) | 400 | as `/auth/role` | — |
| `REFERRAL_CODE_INVALID` (existing) | 400 | as `/auth/role` | `reason`, `pausedMessage?` (also in `details`) |
| `EMAIL_NOT_ALLOWED` (existing) | 400 | as `/auth/role` | — |
| `CONSENT_VERSION_UNKNOWN` (existing) | 400 | unknown legal version in `consent` | as `otp/verify` |
| `OTP_TOO_MANY_ATTEMPTS` (existing) | 429 | any limit in 3.7 | `retryAfterSeconds` |
| `VALIDATION_FAILED` (existing) | 400 | malformed body; Apple/Google sign-up without role or consent | `field` where given |
| `ACCOUNT_SUSPENDED` (existing) | 403 | `PATCH /v1/me` by a suspended account | as today |
| `REFRESH_TOKEN_REUSED` / `REFRESH_TOKEN_INVALID` (existing) | 401 | `refresh` with a token from before a reset or the takeover guard (3.10) | — |

---

## 6. Data

Migration **`prisma/migrations/20261217120000_password_social_auth/migration.sql`** — additive
only (one enum, two tables, one column, `lock_timeout 5s`):

- `enum AuthProvider { APPLE GOOGLE }`
- **`AuthIdentity`** — `id`, `userId` (→ `User`, cascade delete), `provider`, `subject` (the
  provider's `sub`), `email?`, `emailVerified`, `isPrivateRelay`, `createdAt`, `lastUsedAt`;
  unique `(provider, subject)`, index `userId`.
- **`PasswordResetToken`** — `id`, `userId` (→ `User`, cascade delete), `tokenHash` (unique, SHA-256
  hex), `expiresAt`, `usedAt?`, `createdAt`; indexes `userId`, `expiresAt`. Rows are deleted a day
  after expiry by the existing hourly `auth-rate-limit-sweep` job (same Cloud Scheduler job, no
  new one).
- **`User.sessionVersion`** — `INTEGER NOT NULL DEFAULT 0` (3.10). A constant default, so adding
  it is a catalog change with no table rewrite.
- `User.passwordHash` and `User.emailVerifiedAt` already existed and are reused.

---

## 7. What Mario must set up

Nothing here is a secret. None of it is changed by this branch. The security-review fixes add no
setting: the `User.sessionVersion` column ships in the same migration (§6), and the limits of 3.2,
3.7 and §4 are constants in the code.

### 7.1 API environment variables

The API's env vars are set by `.github/workflows/deploy.yml`, step **"Deploy new revision without
traffic"**, in `ENV_VARS` (entries separated by `|`). OpenTofu (`infra/modules/gcp/run.tf`) ignores
the service's env (`lifecycle.ignore_changes`), so it is not the place. Add a line such as:

```sh
ENV_VARS+="|APPLE_CLIENT_IDS=app.on-set,app.on-set.dev|GOOGLE_CLIENT_IDS=<the Web client ID>"
```

| Variable | Example | Notes |
|---|---|---|
| `APPLE_CLIENT_IDS` | `app.on-set,app.on-set.dev` | Comma-separated audiences accepted in Apple identity tokens: the iOS bundle id(s) — production and dev builds. Add a Services ID only if Sign in with Apple is offered on Android/web. Unset → `/auth/apple` answers 503. |
| `GOOGLE_CLIENT_IDS` | `<the Web client ID>` (`…apps.googleusercontent.com`) | Comma-separated audiences accepted in Google ID tokens. The app passes the Web client ID as the server client id on both platforms, so tokens carry it as `aud`. If an iOS build does not, add the iOS client ID too. Unset → `/auth/google` answers 503. |
| `PASSWORD_RESET_URL_BASE` | — | **Retired by UX phase B1** (the reset email carries a code); no longer read, a value left set is ignored. |

The API must be able to reach `appleid.apple.com` and `www.googleapis.com` over HTTPS (to fetch the
signing keys); check this if egress is ever restricted. `RESEND_API_KEY` and the verified
`on-set.app` sending domain already exist (login codes).

### 7.2 Apple Developer

- App ID `app.on-set` (team `LY8LHRDJ97`), and `app.on-set.dev` if dev builds sign in: enable the
  **Sign in with Apple** capability (primary App ID), regenerate the provisioning profiles.
- **Sign in with Apple for Email Communication**: register `on-set.app` and the sender
  `no-reply@on-set.app` (with its SPF/DKIM), so password-reset and login-code emails reach Hide My
  Email relay addresses. Without it, relay users never receive them.
- A **Services ID** (and its return URL) only if Sign in with Apple is added to Android or the web.
- For the token-revocation item below: a Sign in with Apple **key (.p8)** and its **Key ID**.

### 7.3 Google Cloud (OAuth clients, Google Auth Platform)

- OAuth consent screen / branding (app name, support email, `on-set.app` authorised domain,
  privacy policy and terms URLs), scopes `openid email profile`, published to production.
- **Web client** — its client ID is `GOOGLE_CLIENT_IDS` and the app's server client id.
- **iOS client** — bundle id `app.on-set` (and `app.on-set.dev`); the app needs its reversed client
  id as a URL scheme.
- **Android client(s)** — package `app.onset` with the **SHA-1** of each signing key: the Play
  **app-signing** key (Play Console → App integrity), the upload key, and the debug/dev key if used.
- Nothing to configure for the email rule of 3.6, but know its effect: a **Gmail** address or a
  **Google Workspace** account (token `hd` = the address's domain) signs in or up with Google; a
  consumer Google account registered on another address (Outlook, Yahoo, a custom domain without
  Workspace) gets `409 SOCIAL_EMAIL_UNVERIFIED` and uses email or Apple sign-in. This is the strict
  reading kept until Mario decides otherwise.

### 7.4 Universal link / App Link for `https://on-set.app/reset-password`

**UX phase B1**: no new links are emailed. The page and its app links stay as below until the last
link emailed before B1 has expired (60 minutes after B1's API is live); a separate Worker change
then retires them (a static page, the path out of `apple-app-site-association`).

- Served by the invite-links Worker (built on its own branch): the `/reset-password` page and the
  path in `apple-app-site-association` (`LY8LHRDJ97.app.on-set`) and `assetlinks.json`. Deploy that
  Worker version before the app build relies on it.
- iOS: the app's Associated Domains entitlement `applinks:on-set.app`.
- **Android App Links**: `assetlinks.json` needs the release **SHA-256** signing certificate
  fingerprint(s) in the Worker var **`ANDROID_CERT_SHA256`**
  (`infra/workers/invite-links/wrangler.jsonc`; `ANDROID_PACKAGE` is already `app.onset`). With
  Play App Signing that is the **app-signing key's SHA-256 from the Play Console** (App integrity),
  not the upload key's. Mario supplies the value; this branch does not edit the Worker.
- The Worker reset page calls `POST /v1/auth/password/reset` server side. It should send
  `x-onset-client-ip` (the visitor's IP) and `x-onset-proxy-secret` (`PROXY_SHARED_SECRET`), as the
  other proxied calls do; otherwise every web reset shares the Worker's one per-IP bucket (30 / h).

### 7.5 App Store guideline 5.1.1(v) — Sign in with Apple token revocation (FLAG, not built)

An app offering account deletion must, for Sign in with Apple users, **revoke the Apple token** when
the account is deleted (Apple's `/auth/revoke`). This branch does **not** do it. It needs:

- the app to send Apple's **`authorizationCode`** at sign-in (not sent today), which the server
  exchanges at `https://appleid.apple.com/auth/token` for a refresh token and stores (encrypted);
- a Sign in with Apple **.p8 private key**, the **Team ID** (`LY8LHRDJ97`) and the **Key ID**, as a
  secret in Secret Manager, to sign the client secret;
- `DELETE /v1/me` to call `/auth/revoke` for each linked Apple identity.

**Open item, not decided:** Mario decides before App Review whether to build it in this round;
until then it stays flagged here only.

---

## 8. Not in this contract

- No breach check, no password change endpoint for a signed-in user (Forgot password covers it), no
  unlinking of Apple/Google, no list of linked providers in any answer.
- `PASSWORD_NOT_SET` and `isNewUser` do not exist.
- Apple token revocation (7.5).
