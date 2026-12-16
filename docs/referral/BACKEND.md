# Talent referral program — backend notes

The behaviour is defined in [`CONTRACT.md`](./CONTRACT.md); this file covers how the backend
implements it, the rate limits, the rollout and what the owner has to do.

## Where things live

| Part | Code |
| --- | --- |
| Tables | `ReferralCode`, `ReferralRedemption`, `AppSetting`; `User.referredByUserId`, `User.referralCodeId`, `TalentProfile.foundingTalentAt` — migration `20261216120000_referral_program` (additive only) |
| Shared names, DTOs, normalisation | `src/shared/constants/referral.ts`, `src/shared/dto/referral.ts`, `src/shared/referral/code.ts`, `src/shared/constants/disposable-email-domains.ts` |
| Switch (`AppSetting` row `referrals`) | `src/modules/referral/referral-settings.service.ts` |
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
- `POST /v1/auth/role` keeps its existing limits. A bad code there costs nothing extra: the user
  must already hold a verified session, and a wrong code writes nothing.
- `GET /v1/public/signup-config` is served with `Cache-Control: public, max-age=60`, so a change
  to the switch can take up to a minute to reach every app.

## Behaviour notes

- **Seats are taken only on `POST /v1/auth/role`**, in the same transaction that confirms the role,
  with a conditional `usesCount < maxUses` update. With one seat left and many people racing, exactly
  one gets it; the rest get `REFERRAL_CODE_INVALID { reason: USED_UP }`. With the switch **off** a
  valid code still takes a seat (the program keeps counting); an invalid one is ignored.
- `REFERRAL_CODE_INVALID` carries the reason in both `details` (as the contract says) and the
  envelope's usual `params`.
- Self-referral: the `deviceId` sent on `POST /v1/auth/role` is compared with the inviter's push
  tokens (the push registry has no separate device id) and with the `deviceId` of the inviter's own
  redemption. A match sets `flagged`; a flagged redemption counts as a sign-up but never qualifies.
- Switching away from TALENT before a talent profile exists releases the seat.
- Qualification runs only when the approval actually stamps a live talent profile's
  `idVerifiedAt` (admin approve, or a **live** Didit approval; sandbox decisions never count). It is
  idempotent: `qualifiedAt` is written once. A personal code gets +1 seat while `maxUses < 20`;
  the inviter becomes Founding Talent at 3 qualified invitees. `REFERRAL_SEAT_EARNED` is sent only
  when a seat was actually added (none at the cap). Its push carries `data.type` and
  `data.seatsLeft`; its feed row uses the existing `profile` subject type so old apps show it
  generically.
- `foundingTalent` is on the talent's own and public profile views. It is not used in search.
- Admin seat grants are not bound by the 20-seat cap on earned seats (only by `maxUses ≤ 100000`).
  `allTalents: true` first gives a code to every talent who lacks one.
- Revoke with `suspendUsers: true` runs every user who joined through the code through the
  existing suspension flow (same reason, same session invalidation, same `admin.user_suspend`
  audit row per user). Admins and already-suspended users are skipped. The code's owner is not
  touched.
- Campaign codes are normalised like any code, so a leading `ONSET` is dropped (`ONSET-FEST` is
  stored as `FEST`). Every code is shown as `ONSET-<code>`.
- Audit actions: `admin.referral_settings_update`, `admin.referral_code_create`,
  `admin.referral_code_update`, `admin.referral_code_revoke`, `admin.referral_seat_grant`,
  `admin.referral_user_viewed`, plus `admin.user_suspend` per suspended user.

## Rollout

1. **Deploy** with the migration. The switch is off by default (no `AppSetting` row means
   `talentReferralRequired: false`), so sign-up works exactly as before. Codes can already be
   checked and redeemed, and talents get a personal code when they create a profile or open
   Invite friends.
2. **Run the backfill** against production so every existing talent has a code to share:

   ```sh
   pnpm data:backfill-referral-codes --dry-run   # count only
   pnpm data:backfill-referral-codes             # apply; safe to run again
   ```

3. **The owner turns the switch on** in the admin (`PUT /v1/admin/referrals/settings`
   `{ "talentReferralRequired": true }`) once the app build with the Referral code field is out.
   Existing talents keep working: the gate only applies to accounts with no talent profile yet.

To stop new talent sign-ups through codes without removing the requirement, set
`referralsPaused: true` (optionally with `referralsPausedMessage: { "en", "ar" }`). Turning
`talentReferralRequired` off again reopens sign-up to everyone.

## What the owner has to do

- Run the backfill once after the deploy (step 2), and turn the switch on when the app is ready
  (step 3). Nothing else is required: there are no new secrets, environment variables or jobs.
- Optionally create campaign codes for partners in the admin before the switch goes on.
- Decide later, if wanted: the disposable-email list in
  `src/shared/constants/disposable-email-domains.ts` is short and static; extend it in code.
