# Talent referral program — backend notes

The behaviour is defined in [`CONTRACT.md`](./CONTRACT.md); this file covers how the backend
implements it, the rate limits, the rollout and what the owner has to do.

## Where things live

| Part | Code |
| --- | --- |
| Tables | `ReferralCode` (incl. `ownerDeviceIds`), `ReferralRedemption`, `AppSetting`; `User.referredByUserId`, `User.referralCodeId`, `TalentProfile.foundingTalentAt` — migration `20261216120000_referral_program` (additive only; `lock_timeout` 5 s, the `User` foreign keys added `NOT VALID` then validated) |
| Shared names, DTOs, normalisation | `src/shared/constants/referral.ts`, `src/shared/dto/referral.ts`, `src/shared/referral/code.ts`, `src/shared/constants/disposable-email-domains.ts` |
| Switch (`AppSetting` row `referrals`, plus the internal `talentReferralRequiredSince`) | `src/modules/referral/referral-settings.service.ts` |
| Who may hold a personal code, who is gated, check reasons | `src/modules/referral/referral-rules.ts` (`mayHoldPersonalCode`, `referralRequiredFor`, `inviterIsPublic`, `unavailableReason`) |
| `GET /v1/public/signup-config`, `GET /v1/referrals/:code`, `GET /v1/me/referrals` | `src/modules/referral/referral.controller.ts` |
| Redemption on `POST /v1/auth/role` | `ReferralRedemptionService` (`prepare` / `redeemInTx` / `releaseInTx`), called from `AuthService.setRole` |
| Safety net on `POST /v1/talents/me` | `ReferralRedemptionService.assertMayCreateTalentProfile`; the personal code is created right after the profile |
| Qualification | `src/modules/referral/referral-qualification.ts`, called inside `VerificationService.approve` and `DiditService.reconcile` |
| Notification `REFERRAL_SEAT_EARNED` | `NotificationListener.onReferralSeatEarned`, route `REFERRAL_INVITE_FRIENDS_ROUTE` (`/invite-friends`); copy in `notification.templates.ts` |
| Admin `/v1/admin/referrals/**` | `src/modules/admin/referrals/` |
| Backfill | `scripts/backfill-referral-codes.ts` → `src/modules/referral/referral-backfill.ts` |

## Rate limits

- **`GET /v1/referrals/:code`**: at most **10 invalid results per hour** per client IP
  (`referral-check:ip:<ip>`) and, when the app sends `X-Device-Id`, per device
  (`referral-check:device:<id>`). The buckets live in the existing `AuthRateLimit` table, so the
  existing sweep (1 h window + 1 h grace) cleans them. Only invalid results count; once a bucket is
  full, every check from that IP or device gets the existing 429 `OTP_TOO_MANY_ATTEMPTS` envelope
  with `params.retryAfterSeconds`, valid codes included, until the window ends. The limit is
  `REFERRAL_CHECK_INVALID_PER_HOUR` in `src/modules/referral/referral.constants.ts`.
- The normal API throttler applies on top (production only), as for every route.
- `POST /v1/auth/role`, switch on: at most **10 invalid codes per hour** per user
  (`referral-role:user:<id>`) and per client IP (`referral-role:ip:<ip>`), same table, same 429.
  Without it the role call would be a second, unlimited way to test codes. A missing code is not
  counted, and with the switch off nothing is (an invalid code is ignored there).
- `GET /v1/public/signup-config` is served with `Cache-Control: public, max-age=60`, so a change
  to the switch can take up to a minute to reach every app.

## Behaviour notes

- **Seats are taken only on `POST /v1/auth/role`**, in the same transaction that confirms the role.
  The transaction row-locks the user (`SELECT … FOR UPDATE`) and reads what it acts on under that
  lock, so two calls of one user never interleave. It inserts the redemption first (unique
  `userId`: an identical twin call waits, then retries and finds it), then runs the conditional
  seat update (`ACTIVE`, `usesCount < maxUses`, not expired, and for a personal code an owner who
  still holds it and is not suspended or deleted) and re-reads the global pause. With one seat left
  and many people racing, exactly one gets it; the rest get `REFERRAL_CODE_INVALID` with the
  current reason (`USED_UP` for a full code). A user's own identical calls all succeed. With the
  switch **off** a valid code still takes a seat (the program keeps counting); an invalid one is
  ignored.
- **Who has a personal code:** only a `TALENT` with a live, non-minor talent profile. Every new
  account starts as `TALENT` with no profile, so `GET /v1/me/referrals` answers 403 `FORBIDDEN` to
  it (and makes no code), and a code whose owner lost that status reads `REVOKED`. The check shows
  the inviter's first name and photo only for a public (`visibility PUBLIC`, not moderator-hidden,
  not minor) profile.
- **Switch start time:** `PUT /settings` turning `talentReferralRequired` on stores
  `talentReferralRequiredSince` (now) in the same `AppSetting` value; it is kept while the switch
  stays on and cleared when it goes off, and never sent to clients. The `POST /v1/talents/me` safety
  net, and the code demand on a repeat role call by an already-confirmed talent, apply only when
  `roleConfirmedAt` is at or after it (or unset). Talents confirmed earlier are never stranded. A
  value with the switch on but no start time (only possible by hand) gates no confirmed account.
- `REFERRAL_CODE_INVALID` carries the reason in both `details` (as the contract says) and the
  envelope's usual `params`.
- Self-referral: the app generates a random install id and sends it as `X-Device-Id` on
  `GET /v1/me/referrals` and as `deviceId` on `POST /v1/auth/role`. The owner's calls record it in
  `ReferralCode.ownerDeviceIds` (newest first, last 10, one `UPDATE`). A redemption whose `deviceId`
  is one of them, or the `deviceId` of the inviter's own redemption, sets `flagged`; a flagged
  redemption counts as a sign-up but never qualifies. Expo push tokens are not compared.
- Switching away from TALENT releases the seat only if the user never had a talent profile (a
  soft-deleted one counts as had) and the redemption never qualified.
- Qualification runs only when the approval actually stamps a live talent profile's
  `idVerifiedAt` (admin approve, or a **live** Didit approval; sandbox decisions never count). It is
  idempotent: `qualifiedAt` is written once. A personal code gets +1 seat while `maxUses < 20`;
  the inviter becomes Founding Talent at 3 qualified invitees. `REFERRAL_SEAT_EARNED` is sent only
  when a seat was actually added (none at the cap). Its push carries `data.type` and
  `data.seatsLeft`; its feed row uses the existing `profile` subject type so old apps show it
  generically.
- `foundingTalent` is on the talent's own and public profile views. It is not used in search.
- Admin seat grants are not bound by the 20-seat cap on earned seats (only by `maxUses ≤ 100000`).
  `allTalents: true` first gives a code to every adult talent with a live profile who lacks one,
  in batches of 1000 (`createMany`), then grants them all in one statement. The backfill script
  uses the same batches.
- Revoke with `suspendUsers: true` runs the users who joined through the code through the
  existing suspension flow (same reason, same session invalidation, same `admin.user_suspend`
  audit row per user, written right after each suspension), oldest first, at most 500 per call
  (`REFERRAL_ADMIN_REVOKE_SUSPEND_MAX`). The answer is `{ code, suspended, remaining }`; while
  `remaining > 0` the admin calls revoke again. Admins and already-suspended users are skipped. The
  code's owner is not touched.
- `PATCH /codes/:id` never changes a status to or from `REVOKED` (409 `REFERRAL_CODE_REVOKED`).
- Campaign codes are normalised like any code, so a leading `ONSET` is dropped (`ONSET-FEST` is
  stored as `FEST`). Every code is shown as `ONSET-<code>`.
- Audit actions: `admin.referral_settings_update`, `admin.referral_code_create`,
  `admin.referral_code_update`, `admin.referral_code_revoke`, `admin.referral_seat_grant`,
  `admin.referral_user_viewed`, `admin.referral_redemptions_viewed` (the list shows emails), plus
  `admin.user_suspend` per suspended user.

## Rollout

1. **Deploy** with the migration. The switch is off by default (no `AppSetting` row means
   `talentReferralRequired: false`), so sign-up works exactly as before. Codes can already be
   checked and redeemed, and adult talents get a personal code when they create a profile or open
   Invite friends.
2. **Run the backfill** against production so every existing adult talent with a live profile has
   a code to share:

   ```sh
   pnpm data:backfill-referral-codes --dry-run   # count only
   pnpm data:backfill-referral-codes             # apply; safe to run again
   ```

3. **The owner turns the switch on** in the admin (`PUT /v1/admin/referrals/settings`
   `{ "talentReferralRequired": true }`) once the app build with the Referral code field is out.
   Existing talents keep working: the gate only applies to accounts with no talent profile yet
   whose role is confirmed from that moment on.

To stop new talent sign-ups through codes without removing the requirement, set
`referralsPaused: true` (optionally with `referralsPausedMessage: { "en", "ar" }`). Turning
`talentReferralRequired` off again reopens sign-up to everyone.

## What the owner has to do

- Run the backfill once after the deploy (step 2), and turn the switch on when the app is ready
  (step 3). Nothing else is required: there are no new secrets, environment variables or jobs.
- Optionally create campaign codes for partners in the admin before the switch goes on.
- Decide later, if wanted: the disposable-email list in
  `src/shared/constants/disposable-email-domains.ts` is short and static; extend it in code.
