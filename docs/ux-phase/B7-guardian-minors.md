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

Read on every request. `scripts/close-minor-roles.ts` is stricter: it needs the variable set to
`on` or `off` explicitly (below).

## Model

- A **guardian account** is an adult's own account: role `TALENT`, stored account type
  `KID_TALENT`, chosen as `GUARDIAN` in `POST /v1/auth/account-type`. It holds exactly one talent
  profile, its child's, made by guardian setup.
- The onset backfill also typed every **legacy minor's own account** `KID_TALENT`. Such an account
  (role `TALENT`, holding its own profile with `guardianSetupAt` null) is **not** a guardian
  account (B7 review): a `KID_TALENT` account is a guardian account only while it has no profile
  (setup not run yet) or its profile is guardian-managed. No stored row changes; the rule reads the
  profile, and only with the switch on, only for a `KID_TALENT` account.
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
- A **KID role** is a role with `ageGroup: "KID"` whose ages meet the KID rule: an upper age, and
  both bounds at most 17 (`kidRoleAgeIssue` is null). It is for guardian-managed minors only. Every
  KID role written with the switch on meets the rule.
- A KID role is **open to children** only while its project owner is a verified producer **now**:
  the badge is read at every feed, role detail, save, saved-role deadline reminder, apply,
  invitation and offer, not only when the role was written (B7 review). A lapsed or removed badge
  closes it to children until it is renewed. (Switch on, the deadline reminder reminds a talent only
  of a saved role still open to them by the feed's rule; off, it is as before.)
- A **legacy KID role** is a row with `ageGroup: "KID"` whose ages break the KID rule (no ages, no
  upper age, an adult or a mixed range), written before the adult-only rule. With the switch on it
  is read as with the switch off, as a role like any other: adults get exactly the switch-off
  answers on it (listed, open while its range is adult, `409 ROLE_NOT_OPEN` while it goes below
  18), and children never see or take it (`ROLE_FOR_ADULTS`). Writing it with the switch on (edit,
  reopen) still asks for a KID range or another `ageGroup` (`400 ROLE_KID_AGE_RANGE`), as before.
- **Legacy minors** (`isMinor` without guardian setup, from before the adult-only rule) keep
  today's rules with the switch off. With it on they reach nobody: they have no verified guardian.

## Who reaches what

| | switch off | switch on |
|---|---|---|
| adult talent profile | as today | as today |
| legacy minor, consent `APPROVED` | as today | nobody |
| guardian-managed, consent `APPROVED` | nobody | verified producers only |
| guardian-managed, consent not `APPROVED` | nobody | nobody |
| KID role in feeds, role detail, save, alerts | as today: a legacy minor role, listed while open, closed to applications | minors' accounts only, while the project owner is verified now |
| other roles in feeds, legacy KID roles included | everyone | everyone but minors' accounts |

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
  `params.type` the current choice. A legacy minor's own `KID_TALENT` account's choice is `TALENT`:
  `TALENT` answers `200` as the first time, `GUARDIAN` is `409` `params.type: "TALENT"`.

### `user.guardian` (every token answer, `GET /v1/me`)

Optional; `true` on a guardian account while the switch is on; absent otherwise, a legacy minor's
own `KID_TALENT` account included.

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
  profile already there → `409 TALENT_PROFILE_EXISTS`. A legacy minor's own `KID_TALENT` account
  is not a guardian account → `403 GUARDIAN_ACCOUNT_REQUIRED` (it was `409 TALENT_PROFILE_EXISTS`
  before the B7 review).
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
- Admin verification queue: `profile.guardianManaged: true`, `profile.guardianName`. This is the
  admin's only view of a child: an admin's `GET /v1/talents/:id` (or `/v1/public/talents/:id`) of a
  guardian-managed profile is `404`, switch on or off, like the anonymous read (the admin read opens
  only what the anonymous read opens). No admin screen in this repo reads it.
- `idVerifiedAt` and `verifiedAt` on a guardian-managed profile are the **guardian's** ID check (the
  account holder's), not the child's. See "The child's `idVerifiedAt`" below.

### Roles: `POST /v1/projects/:id/roles`, `PATCH /v1/roles/:id`

- Off: as today (`ageGroup: "KID"` → `400 VALIDATION_FAILED`; under-18 ages →
  `400 ROLE_AGE_BELOW_ADULT`).
- On: `ageGroup` may be `"KID"`. A KID role (as it will be stored) with no `ageMax`, or a bound
  above 17 → `400 ROLE_KID_AGE_RANGE`, `params.field` `"ageMin"` or `"ageMax"`. Any other role keeps
  the adult rule (`400 ROLE_AGE_BELOW_ADULT`, `params.field: "ageMin"` and `params.issues`, the
  create's issue list, on create and on PATCH alike).
- On: creating, editing, submitting or reopening a KID role needs the project owner to be a
  verified producer → `403 PRODUCER_NOT_VERIFIED`.

### Reopen applications: `POST /v1/projects/:id/reopen-applications`

- Off: as today.
- On: when the auto-closed roles it would bring back include a KID role and the project owner is
  not verified now → `403 PRODUCER_NOT_VERIFIED` (the single-role reopen's answer and messages), and
  nothing is reopened. A KID role closed by hand, or a legacy KID role, needs no badge.

### Apply: `POST /v1/roles/:roleId/applications`

- Off: as today (a minor → `403 APPLICATION_NOT_ALLOWED`; a role with under-18 ages →
  `409 ROLE_NOT_OPEN`).
- On: a KID role whose project owner is not verified now → `409 ROLE_NOT_OPEN` with the generic
  title ("This role is not currently accepting applications"), for every talent, before the
  age-group rule; the role is also off the child's feed and its detail is `404`.
- On: a KID role and a talent that is not guardian-managed → `403 APPLICATION_NOT_ALLOWED`
  `params.reason: "ROLE_FOR_MINORS"`; any other role (a legacy KID role included) and a minor →
  `"ROLE_FOR_ADULTS"`; a KID role and consent not `APPROVED` → `403 TALENT_MINOR_CONSENT_REQUIRED`.

### Offer: `POST /v1/applications/:id/book`

- On: a KID role whose project owner is not verified now → `403 PRODUCER_NOT_VERIFIED`, nothing
  written. The title says whose badge: "Verify your account to cast guardian-managed minors" to the
  owner, "The project owner's account must be verified to cast guardian-managed minors" to a team
  member (B6).
- On: the same age-group rule → `403 BOOKING_NOT_ALLOWED` `params.reason`
  (`ROLE_FOR_MINORS` | `ROLE_FOR_ADULTS`); consent not `APPROVED` →
  `403 TALENT_MINOR_CONSENT_REQUIRED`.
- On: the producer side keeps reading its applicants while the owner is unverified
  (`GET /v1/projects/:id/applications`, `GET /v1/applications/:id`); only new applications,
  invitations and offers on the KID role wait for the badge.
- Off: an offer to a guardian-managed profile → `403 BOOKING_NOT_ALLOWED`
  `params.reason: "ROLE_FOR_ADULTS"`. Everything else as today.

### Accepting an offer: `POST /v1/bookings/:id/accept`

- On (Mario's pick, 2026-12-22): an offer on a KID role is accepted only while the project's owner
  is verified now. If the owner's badge lapsed or was removed after the offer was made →
  `403 BOOKING_NOT_ALLOWED` `params.reason: "OWNER_NOT_VERIFIED"` (`OFFER_OWNER_NOT_VERIFIED` in
  `src/shared/dto/guardian.ts`), and the booking stays `ISSUED`. The guardian can still decline
  it, and can accept it once the owner re-verifies. The owner's badge is the one read, also when a
  team member made the offer (B6).
- On, any other role, and Off: as today, with no extra read.

### Invitations: `POST /v1/invitations`, `GET /v1/invitations/roles`

- On: a minor only to a KID role, an adult only to any other role → `403 INVITATION_NOT_ALLOWED`
  `params.reason: "AGE_GROUP_MISMATCH"`. The invite sheet lists only the roles that fit.
- On: a KID role whose project owner is not verified now is not open → `403 INVITATION_NOT_ALLOWED`
  `params.reason: "ROLE_NOT_OPEN"`, as for any closed role, and it is off the invite sheet. (Before
  the B7 review this answered `404`, from the talent check that follows.)
- A talent this producer may not reach (the table above) → `404`, as today for a talent search
  does not show.

## With the other UX steps (B2, B3a, B3b, B4, B6)

B7 was built before these steps merged. With the switch off nothing below changes an answer. With it
on, B7's rules apply on top of theirs; where the two met, the safer reading was taken:

- **Project team (B6).** A team member acts for the project's producer, so creating, editing,
  submitting or reopening a KID role reads the **project owner's** badge (decision 6), never the
  member's own: an unverified editor may add a KID role to a verified owner's project, and a
  verified editor may not add one while the owner is unverified (`403 PRODUCER_NOT_VERIFIED`).
  The same holds after the role is written: a KID role is open to children, and takes offers and
  the bulk reopen, only while the owner is verified now, whoever acts.
  Project-scoped reads and actions work for members as for the owner, within their permission:
  applicant rows (`guardianManaged`), offers on KID roles (same owner, age-group and consent
  rules), and the producer side of a child's thread (`guardianManaged`, `guardianName`). The member's own
  account rules still decide talent search, saved talents and `GET /v1/talents/:id` (B6), so a
  child reaches a member there only when the member is verified now. An invitation by a member
  needs the child reachable for the member **and** for the project's owner, in whose name it goes
  (B6 already asks both to list the talent); otherwise `404`, and the owner's KID roles stay off
  the member's invite sheet.
- **Visibility and value lists (B3a).** The minor rule sits beside B3a's visibility rule, never in
  place of it: a child is listed for a verified producer only, and a `VERIFIED_PRODUCERS` child
  needs that anyway. `shareable` follows the anonymous read, so it is `false` for every
  guardian-managed profile (and, switch on, for every minor). Client links leave out every minor,
  as before. KID roles take B3a's role criteria and value lists like any role. Guardian setup keeps
  its `gender` on the list shipped builds know; `genderIdentity` and the other B3a fields are set
  with `PATCH /v1/talents/me`, under B3a's rules.
- **Archive and producer phone (B3b).** An archived draft with a KID role is re-published by its
  owner only (B6 with B3b), and the KID-role check runs at that submit as at any other. A child's
  accepted booking carries `producerPhone` to the guardian's account, the only login.
- **Plans (B4).** A guardian account is a TALENT account and has a plan like any other; the token
  user carries `plan`, `planChangedAt` and, switch on, `guardian`.
- **Messages (B2).** Threads stay on the guardian's account; B2's pins, replies and filters work
  as for any talent.

## The child's `idVerifiedAt` (B7 review)

The guardian's approved ID stamps `idVerifiedAt` on the one profile the account holds, the child's.
That is kept on purpose:

- It is the only record on our side of the guardian's own check: a guardian account has no profile
  of its own, so moving it elsewhere would need a new column (a migration).
- Consent follows it exactly (manual approval, a live Didit result), the Didit "already verified"
  guard reads it, and the manual-rejection rule (`keepIfVerified`) relies on it.
- Its effects: the trust ladder's ID slot ("Verified 4/4") and the applicant row's `verifiedAt`, and
  the trust-first applicant sort (verified group first). Only children with approved consent reach
  a KID role, and approved consent goes with the stamp, so every child on a KID role sorts in the
  verified group; a child whose guardian's approval is withdrawn loses both at once. Adults and
  children never share a role, so the stamp never ranks a child above an adult.
- The app should label it as the guardian's ID on a guardian-managed profile (`guardianManaged`).

## Didit and the guardian's age (B7 review)

A live Didit approval approves the guardian's consent with no check that the ID holder is an adult.
We have no date of birth to check: the decision we fetch (`GET /v3/session/{id}/decision/`) is
parsed down to `session_id`, `workflow_id`, `vendor_data`, `status`, `session_url` and
`expires_at` (`didit.client.ts`), unknown keys are dropped, provider bodies are never logged, and
`DiditVerification` stores no document data. So nothing was added. To refuse an under-18 holder we
need one of:

1. **The document's date of birth in the decision** of our workflow (an ID-verification block with
   the holder's date of birth, or an age), confirmed against a real decision from our live workflow
   (field name, format, and whether it is always present on `Approved`). Then `reconcile` would,
   for an account holding a guardian-managed profile, record an `Approved` decision whose holder is
   under 18 as `REJECTED` with a reason ("The ID holder must be 18 or over to act as a guardian"),
   leave consent and `idVerifiedAt` unset, and queue it for an admin.
2. **A minimum-age rule in the Didit workflow itself**, so an under-18 document comes back
   `Declined`: no code change (it maps to `REJECTED` today), but it applies to every talent check
   on that workflow, or needs a separate workflow for guardian accounts.

The manual review path is unchanged: an admin approving a guardian's `NATIONAL_ID` / `PASSPORT`
sees the document.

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

`GUARDIAN_MINORS=on|off pnpm data:close-minor-roles [--dry-run]`. The script needs
`GUARDIAN_MINORS` set explicitly, to the value the app runs with: unset, empty or blank exits `2`
with `GUARDIAN_MINORS is not set. Set it to "on" or "off" ...`, and any other value exits `2` with
`GUARDIAN_MINORS must be "on" or "off"`, both before the database is opened (B7 review: the two runs
close different roles, so a host without the variable must not get the off run by default).
`--dry-run` prints the report and writes nothing, as before. Off: as before. On: KID roles stay
open, and a guardian-managed child's applications, offers and bookings on KID roles are left
alone; under-18 ranges on other roles, legacy KID roles (closed as the switch-off run closes them,
with a child's activity on them) and every other minor's activity wind down as before.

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
