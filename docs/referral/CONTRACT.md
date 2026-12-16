# Talent referral program — backend ↔ mobile ↔ admin contract

Source: the owner-approved plan "On-Set talent referral program plan" (Claude Doc, rev 14, approved
2026-12-16) with the owner's adjustments:
- **Producers and agencies sign up exactly as today.** No referral code, no invite links, no limits.
- **Talents use the normal sign-up form with one more required field, "Referral code".** No new
  sign-up flow or screens. An invite link only pre-fills that field.
- **No request-access / waitlist.** The owner said "don't invent a new UX with possibility to request
  an access", so there is no Request access link, no waitlist form, no `access_requests` table, no
  approval codes. (Owner may ask for it later; it is out of this build.)
- Open questions take the plan's defaults: 5 seats per talent, +1 per qualified invitee, up to 20;
  rewards = seats + Founding Talent badge (no money; the premium month waits for Talent Premium);
  links on `https://on-set.app/i/<CODE>`.

Same file, byte for byte, in `ecc-backend/docs/referral/CONTRACT.md`, `ecc-mobile/docs/referral/CONTRACT.md`
and `ecc-admin/docs/referral/CONTRACT.md`. Backend `src/shared/**` is the source of truth for names;
error codes and DTO fields below must match it exactly. Naming: everything is **referral** (the
backend already has an unrelated `invitation` module for producer → talent role invites).

## 1. Codes
- Personal code: 8 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (31 symbols, no 0/O/1/I/L).
  Shown as `ONSET-7KQ4M2XA`. Campaign code: 4–24 characters `[A-Z0-9-]`, admin-chosen (e.g.
  `AUC-THEATRE`) or generated.
- **Normalisation** (backend and clients, one shared function each side): trim, upper-case, drop
  spaces, `-`, `_`, and a leading `ONSET` prefix. Stored normalised. `onset-7kq4 m2xa` → `7KQ4M2XA`;
  `AUC-THEATRE` → `AUCTHEATRE`.
- Link: `https://on-set.app/i/<normalised code>`. The app also accepts `onset://i/<code>`.
- Kinds: `PERSONAL` (one per talent, created lazily on first need and by a backfill script) and
  `CAMPAIGN` (admin). Status: `ACTIVE | PAUSED | REVOKED`.
- Only a `TALENT` with a **live, non-minor talent profile** gets or uses a personal code. A new
  account (TALENT, no profile yet), a deleted profile or a minor gets none.
- Personal seats: `maxUses` starts at 5; +1 for each qualified invitee while `maxUses < 20`. Admin
  seat grants add to `maxUses` with no cap.

## 2. Settings (server switch)
`GET /v1/public/signup-config` — anonymous, no auth, cacheable 60 s.
```json
{ "talentReferralRequired": false, "referralsPaused": false,
  "referralsPausedMessage": null }
```
`referralsPausedMessage` is `{ "en": string, "ar": string } | null`. Stored in the DB (admin-editable),
defaults: required `false`, paused `false`. **The switch stays off until the owner turns it on.**
An app that can't load this (offline, old server, 404) treats it as `talentReferralRequired: false`
and relies on the `REFERRAL_CODE_REQUIRED` error below to show the field.

## 3. Checking a code
`GET /v1/referrals/:code` — anonymous. Reserves nothing.
- 200 valid:
  `{ "valid": true, "code": "7KQ4M2XA", "displayCode": "ONSET-7KQ4M2XA", "kind": "PERSONAL",
     "inviterFirstName": "Mona", "inviterPhotoUrl": "https://…" | null, "partnerName": null }`
  (campaign: `inviterFirstName`/`inviterPhotoUrl` null, `partnerName` = admin partner name or null).
  Personal: `inviterFirstName`/`inviterPhotoUrl` are null unless the inviter's talent profile is
  public (visibility `PUBLIC`, not hidden by a moderator, not a minor).
- 200 invalid: `{ "valid": false, "reason": "NOT_FOUND" | "USED_UP" | "EXPIRED" | "REVOKED" | "PAUSED" }`.
  `PAUSED` = the code is paused **or** `referralsPaused` is on; then also
  `"pausedMessage": { "en", "ar" } | null`. A personal code whose owner is deleted, suspended, no
  longer `TALENT`, or has no live non-minor talent profile = `REVOKED`.
- Rate limit: at most 10 invalid results per hour per IP and per `X-Device-Id` header (when sent),
  using the existing `AuthRateLimit` table/sweep; plus the normal throttler. Over the limit: the
  existing 429 shape.

## 4. Redeeming — where the seat is taken
`POST /v1/auth/role` (`SetRoleInput`) gains two optional fields:
`referralCode?: string` (≤ 40 chars, normalised server-side) and `deviceId?: string` (≤ 128): the
app's random install id, the same value it sends as `X-Device-Id`.
For `role: TALENT`:
- `talentReferralRequired` on and no code → **400 `REFERRAL_CODE_REQUIRED`**, nothing written.
- "Switch on" here means: on, and the account is not a `TALENT` whose role was confirmed before the
  owner turned it on (such accounts are treated as switch off; a valid code still takes a seat).
- code invalid (any reason above) → **400 `REFERRAL_CODE_INVALID`** with
  `details: { reason, pausedMessage? }`, nothing written. On the wire these travel in the error
  envelope's `params` (`params.reason`, `params.pausedMessage`), repeated as the envelope's top-level
  `details` (`details.reason`). Applies only when the switch is on;
  with the switch off an invalid code is ignored and the role is set as today.
- Rate limit (switch on): at most 10 invalid codes per hour per user and per IP; over it, every
  code on this call gets the existing 429 (`OTP_TOO_MANY_ATTEMPTS`, `params.retryAfterSeconds`). A
  missing code is not counted.
- code valid → in **one transaction**: conditional update `usesCount = usesCount + 1 WHERE
  status = ACTIVE AND usesCount < maxUses AND (expiresAt IS NULL OR expiresAt > now)`; zero rows →
  `REFERRAL_CODE_INVALID { reason: USED_UP }` ("This invite was just used up"). Insert the
  redemption, set `User.referredByUserId` (personal) and `User.referralCodeId`, confirm the role.
- Idempotent: a user who already has a redemption never takes a second seat; the call succeeds
  (also when an identical call took the last seat a moment earlier).
- A user can't redeem their own personal code (`REFERRAL_CODE_INVALID { reason: NOT_FOUND }`).
- Disposable email domains (small static list in `src/shared/constants`) → **400 `EMAIL_NOT_ALLOWED`**
  for talents when the switch is on.
- Changing the role away from TALENT releases the seat (`usesCount - 1`, redemption deleted) only
  if the user never had a talent profile (a deleted one counts) and the redemption never qualified.
For `role: PRODUCER` the fields are ignored. Nothing changes for producers.

Safety net: `POST /v1/talents/me` (create talent profile) with the switch on and no redemption for
the user → 400 `REFERRAL_CODE_REQUIRED`, only when the user's role was confirmed at or after the
moment the owner turned the switch on (or is not confirmed yet). Accounts confirmed earlier, and
accounts that already have a talent profile, are never affected.

Self-referral flag: if `deviceId` equals an install id the inviter sent as `X-Device-Id` on
`GET /v1/me/referrals` (the last 10 are kept) or the `deviceId` of the inviter's own redemption,
the redemption is `flagged = true`: it counts as a sign-up but never as qualified for rewards, and
admin sees it.

## 5. The talent's own referrals
`GET /v1/me/referrals` — only a `TALENT` with a live, non-minor talent profile; anyone else
(including a new account with no profile yet, and minors) gets the existing 403 `FORBIDDEN` and no
code is made. Creates the personal code on first call. Send the install id as `X-Device-Id`.
```json
{ "code": "7KQ4M2XA", "displayCode": "ONSET-7KQ4M2XA",
  "link": "https://on-set.app/i/7KQ4M2XA", "status": "ACTIVE",
  "seatsTotal": 5, "seatsUsed": 2, "seatsLeft": 3, "seatsCap": 20,
  "qualifiedCount": 1, "foundingTalent": false,
  "invitees": [ { "id": "…", "firstName": "Omar", "photoUrl": null,
                  "joinedAt": "2026-12-16T10:00:00.000Z",
                  "status": "JOINED" | "PROFILE_DONE" | "VERIFIED" } ] }
```
`invitees`: newest first, at most 100. `firstName: string | null` (null when no name is on file).
`PROFILE_DONE` = talent profile created; `VERIFIED` = ID verification approved (= qualified).

## 6. Qualification and rewards
- When a talent's identity verification is **approved** (Didit webhook or admin approval) and they
  have an unflagged, unqualified redemption: set `qualifiedAt`; for a personal code give the owner
  +1 seat (cap 20), then if the owner now has ≥ 3 qualified invitees set Founding Talent. Runs on
  approval, idempotent, inside the existing approval path (no timer).
- Notification to the inviter: new type **`REFERRAL_SEAT_EARNED`**, data `{ "seatsLeft": number }`,
  EN + AR (Egyptian colloquial), `actionRoute: "/invite-friends"` on the stored row and in the push
  data. Old apps show it generically. The app opens Invite friends.
- `foundingTalent: boolean` is added (additive) to the talent's own profile DTO and the public talent
  DTO. Never used in search ranking.

## 7. Admin (all under `/v1/admin/referrals`, existing admin auth + audit log)
- `GET /settings` → the §2 object. `PUT /settings` same shape (partial allowed).
- `GET /codes?kind=&status=&q=&cursor=&limit=` → `{ items: AdminReferralCode[], nextCursor }`.
  `AdminReferralCode = { id, code, displayCode, kind, status, label, partnerName, ownerUserId,
  ownerName, maxUses, usesCount, qualifiedCount, flaggedCount, expiresAt, createdAt }`.
- `GET /codes/:id` → one `AdminReferralCode` (same shape as a list item); unknown id → 404 `NOT_FOUND`.
- `POST /codes` `{ code?, label, partnerName?, maxUses (1–100000), expiresAt? }` → creates CAMPAIGN;
  `code` taken → 409 `REFERRAL_CODE_TAKEN`.
- `PATCH /codes/:id` `{ label?, partnerName?, maxUses?, expiresAt?, status? }` (personal codes:
  only `status` and `maxUses`). `status: REVOKED`, or any `status` on a revoked code → 409
  `REFERRAL_CODE_REVOKED` (revoking is the endpoint below; REVOKED is final).
- `GET /codes/:id/redemptions?cursor=` → `{ items: [{ id, userId, userName, email, redeemedAt,
  qualifiedAt, flagged, suspended }], nextCursor }`. Audited (it shows emails).
- `POST /codes/:id/revoke` `{ suspendUsers: boolean, reason: string }` → status REVOKED,
  `{ code: AdminReferralCode, suspended: number, remaining: number }`. With `suspendUsers` the
  users who joined through it are suspended with the existing suspension flow, at most 500 per
  call (oldest first); `remaining` > 0 → call revoke again (same body) to continue.
- `POST /seat-grants` `{ userId?: string, allTalents?: boolean, seats: 1–50 }` (exactly one target)
  → `{ codesUpdated }`. Only adult talents with a live profile; `userId` of anyone else → 400.
- `GET /users/:userId` → `{ code: AdminReferralCode | null, referredBy: { userId, name, codeId,
  kind } | null, invitees: same items as redemptions }`.

## 8. Not in this build
Waitlist / request access; money rewards; the premium month; producer invite links; deferred deep
link SDKs. Rollout per the plan: backend ships with the switch off; existing talents get codes;
the owner turns the switch on when the app build with the field is out.
