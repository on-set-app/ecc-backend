# UX phase B7: guardian-managed minors

Backend branch `feat/ux-b7-guardian-minors`. Errors use the usual problem+json envelope (`code`,
`status`, `title`, `params`). Shared types: `src/shared/dto/guardian.ts` (exported from `@shared`).
The rules live in `src/modules/guardian/minor-reach.ts`.

Everything here sits behind the `GUARDIAN_MINORS` switch, which is **off** by default. With it off,
every route answers exactly as before for every caller; the only new route is
`GET /v1/public/features`, and the two guardian routes answer `403 ACCOUNT_TYPE_UNAVAILABLE`.

## The switch

| env `GUARDIAN_MINORS` | meaning |
|---|---|
| unset, empty, `off` | off (default) |
| `on` | on |
| anything else | the app refuses to boot |

Read on every request. `scripts/close-minor-roles.ts` reads it by the same rule.

## Model

- A **guardian account** is an adult's own account: role `TALENT`, stored account type
  `KID_TALENT`, chosen as `GUARDIAN` in `POST /v1/auth/account-type`. It holds exactly one talent
  profile, its child's, made by guardian setup.
- A profile is **guardian-managed** when `TalentProfile.guardianSetupAt` is set (only guardian setup
  sets it). It is also `isMinor`.
- Its **consent** (`guardianConsentStatus`) starts `PENDING` and follows the guardian's own talent
  ID verification (`NATIONAL_ID` / `PASSPORT`, the check that stamps `idVerifiedAt`):
  - manual approval → `APPROVED`;
  - manual rejection → `REJECTED`, unless the account already holds an approved ID;
  - a live Didit result → its status (`APPROVED`, `REJECTED`, `EXPIRED`, `PENDING`), as
    `idVerifiedAt` follows it.
- A **verified producer** is one whose verification badge is on now: `verified` and
  `verificationExpiresAt` null or in the future. For roles, the project owner's.
- A **KID role** is a role with `ageGroup: "KID"`: for guardian-managed minors only. It needs an
  upper age, and both bounds at most 17.
- **Legacy minors** (`isMinor` without guardian setup, from before the adult-only rule) keep
  today's rules with the switch off. With it on they reach nobody: they have no verified guardian.

## Who reaches what

| | switch off | switch on |
|---|---|---|
| adult talent profile | as today | as today |
| legacy minor, consent `APPROVED` | as today | nobody |
| guardian-managed, consent `APPROVED` | nobody | verified producers only |
| guardian-managed, consent not `APPROVED` | nobody | nobody |
| KID role in feeds, role detail, save, alerts | as today: a legacy minor role, listed while open, closed to applications | minors' accounts only |
| other roles in feeds | everyone | everyone but minors' accounts |

"Nobody" covers producer search, profile reads (by id, public by id, by slug), saved talents, the
invite sheet, invitations, client links, saved-search and role-match alerts, and referral. The
owner always reads its own profile. Public reads without a producer token never show a
guardian-managed profile (with the switch on, no minor at all), and such a profile has no slug.

## Endpoints

### `GET /v1/public/features` (new, anonymous)

```
200 { "guardianMinors": boolean }
Cache-Control: public, max-age=60
```

### `POST /v1/auth/account-type` (B1)

Body unchanged: `{ type: "TALENT" | "PRODUCER" | "GUARDIAN", referralCode?, deviceId? }`.

- Off: `GUARDIAN` → `403 ACCOUNT_TYPE_UNAVAILABLE`, `params { type: "GUARDIAN" }`, nothing written.
- On: `GUARDIAN` types the account as a guardian account. `200 TokenPair` with
  `user.role: "TALENT"`, `user.guardian: true`. `referralCode` is ignored: no referral seat.
- On, a typed account: the current choice of a guardian account is `GUARDIAN`, so `TALENT` there
  (or `GUARDIAN` on another talent account) is `409 ACCOUNT_TYPE_ALREADY_SET` with
  `params.type` the current choice.

### `user.guardian` (every token answer, `GET /v1/me`)

Optional; `true` on a guardian account while the switch is on; absent otherwise.

### `POST /v1/talents/me/guardian-setup` (new, TALENT token)

```
{
  guardianName: string,      // 2–120, name rules of fullName
  displayName: string,       // the child's, 2–80, name rules of displayName
  dob: string,               // ISO datetime; under 18 and not in the future
  gender: "MALE" | "FEMALE",
  governorate: EgyptGovernorate,
  consents: [{ kind: "GUARDIAN_CONSENT", version: "2026-12-21" }]   // required
}
```

- `201 TalentPublicView` (the owner view) with `guardianManaged: true`, `guardianName`,
  `guardianConsentStatus: "PENDING"`. The same body again → `200`, same view, nothing written.
- Checks in order: `401`; the role and type guards (`403`); switch off →
  `403 ACCOUNT_TYPE_UNAVAILABLE` `params { type: "GUARDIAN" }` before the body is read; body →
  `400 VALIDATION_FAILED`, `400 GUARDIAN_CHILD_AGE_INVALID` (`params.field: "dob"`),
  `400 CONSENT_REQUIRED` (`params.field: "consents"`), B5's `CONSENT_KIND_NOT_ALLOWED` /
  `CONSENT_VERSION_UNKNOWN`; not a guardian account → `403 GUARDIAN_ACCOUNT_REQUIRED`; another
  profile already there → `409 TALENT_PROFILE_EXISTS`.
- One transaction under the account's role-write lock (parallel calls: one `201`, the rest `200`):
  the profile (`isMinor`, `guardianName`, `guardianSetupAt`, consent `PENDING`, `city` empty, no
  categories, no slug) and the tick as a `UserConsent` row (`GUARDIAN_CONSENT`, context
  `TALENT_PROFILE` + the profile id).

### `POST /v1/talents/me`

Switch on, a guardian account without a profile → `409 GUARDIAN_SETUP_REQUIRED`. Otherwise
unchanged.

### Profile views

- Owner (`GET/PATCH /v1/talents/me`, own `GET /v1/talents/:id`): `guardianManaged: true`,
  `guardianName`, `guardianConsentStatus` on a guardian-managed profile.
- Producer (`GET /v1/talents/:id`, `GET /v1/public/talents/:id` with a producer token, search rows):
  `guardianManaged: true`; never the guardian's name.
- Applicant preview (`talent` on a producer's application rows): `guardianManaged: true`.
- Thread counterparty on the producer's side: `guardianManaged: true`, `guardianName`.
- Admin verification queue: `profile.guardianManaged: true`, `profile.guardianName`.

### Roles: `POST /v1/projects/:id/roles`, `PATCH /v1/roles/:id`

- Off: as today (`ageGroup: "KID"` → `400 VALIDATION_FAILED`; under-18 ages →
  `400 ROLE_AGE_BELOW_ADULT`).
- On: `ageGroup` may be `"KID"`. A KID role (as it will be stored) with no `ageMax`, or a bound
  above 17 → `400 ROLE_KID_AGE_RANGE`, `params.field` `"ageMin"` or `"ageMax"`. Any other role keeps
  the adult rule (`400 ROLE_AGE_BELOW_ADULT`, `params.field: "ageMin"`).
- On: creating, editing, submitting or reopening a KID role needs the project owner to be a
  verified producer → `403 PRODUCER_NOT_VERIFIED`.

### Apply: `POST /v1/roles/:roleId/applications`

- Off: as today (a minor → `403 APPLICATION_NOT_ALLOWED`; a role with under-18 ages →
  `409 ROLE_NOT_OPEN`).
- On: a KID role and a talent that is not guardian-managed → `403 APPLICATION_NOT_ALLOWED`
  `params.reason: "ROLE_FOR_MINORS"`; any other role and a minor → `"ROLE_FOR_ADULTS"`; a KID role
  and consent not `APPROVED` → `403 TALENT_MINOR_CONSENT_REQUIRED`.

### Offer: `POST /v1/applications/:id/book`

- On: the same age-group rule → `403 BOOKING_NOT_ALLOWED` `params.reason`
  (`ROLE_FOR_MINORS` | `ROLE_FOR_ADULTS`); consent not `APPROVED` →
  `403 TALENT_MINOR_CONSENT_REQUIRED`.
- Off: an offer to a guardian-managed profile → `403 BOOKING_NOT_ALLOWED`
  `params.reason: "ROLE_FOR_ADULTS"`. Everything else as today.

### Invitations: `POST /v1/invitations`, `GET /v1/invitations/roles`

- On: a minor only to a KID role, an adult only to any other role → `403 INVITATION_NOT_ALLOWED`
  `params.reason: "AGE_GROUP_MISMATCH"`. The invite sheet lists only the roles that fit.
- A talent this producer may not reach (the table above) → `404`, as today for a talent search
  does not show.

## Switch turned off with data in place

Nothing is deleted or rewritten, and every route answers as with the switch never on.
Guardian-managed profiles drop out of every list and read above. KID roles become legacy minor
roles: still listed while open, closed to applications (`409 ROLE_NOT_OPEN`) and invitations
(`403 INVITATION_NOT_ALLOWED`, `params.reason: "ROLE_NOT_OPEN"`), and no new one can be made. New applications, invitations, offers and setups are refused with the
answers of the switch-off column. Applications stay in the producer's lists, threads stay
readable, and an offer already made can still be accepted or declined. The guardian keeps reading
and editing the profile; `user.guardian` disappears from the session. Running the close-minor-roles
script with the switch off then closes the KID roles and winds down the children's activity, as it
does for every legacy minor role.

## Close-minor-roles script

`pnpm data:close-minor-roles [--dry-run]` reads `GUARDIAN_MINORS`. Off: as before. On: KID roles stay
open, and a guardian-managed child's applications, offers and bookings on KID roles are left
alone; under-18 ranges on other roles and every other minor's activity wind down as before.

## Migration

`20261221170000_ux_b7_guardian_minors`, additive: `ConsentDoc` + `GUARDIAN_CONSENT`,
`ConsentContextType` + `TALENT_PROFILE`, `TalentProfile.guardianSetupAt` (nullable). Starts with
`SET lock_timeout = '5s'`; no stored value is read or rewritten. Reverse: drop the column (enum
values stay, unused).

## Error codes

New: `GUARDIAN_ACCOUNT_REQUIRED` (403), `GUARDIAN_SETUP_REQUIRED` (409),
`GUARDIAN_CHILD_AGE_INVALID` (400), `CONSENT_REQUIRED` (400), `ROLE_KID_AGE_RANGE` (400).
New `params.reason` values: `ROLE_FOR_MINORS`, `ROLE_FOR_ADULTS` (on `APPLICATION_NOT_ALLOWED`,
`BOOKING_NOT_ALLOWED`), `AGE_GROUP_MISMATCH` (on `INVITATION_NOT_ALLOWED`).
