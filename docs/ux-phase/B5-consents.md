# UX phase B5: stored tick boxes (consents)

Backend branch `feat/ux-b5-consents`. Errors use the usual problem+json envelope (`code`, `status`,
`title`, `params`). Shared types: `src/shared/dto/consent.ts` and `src/shared/constants/consents.ts`
(exported from `@shared`).

What changes:
- `UserConsent` stores every tick box the app shows next to an action, next to the Terms / Privacy
  acceptances it already held (migration `20261221130000_ux_b5_consents`, additive only).
- Apply, project submit, send offer and report take an optional `consents` list, stored in the
  same transaction as the action.
- New `GET /v1/me/consents` (the caller's own rows).
- New error code `CONSENT_KIND_NOT_ALLOWED` (400).

Nothing else moves: the four actions answer the same bodies, and a request without ticks behaves
exactly as before.

## Data

```prisma
enum ConsentDoc {                 // the stored kind
  TERMS
  PRIVACY
  APPLY_AVAILABLE_FOR_DATES       // the talent is free on the shoot dates
  APPLY_SHARE_PROFILE             // the talent lets the project owner see their profile
  PROJECT_LEGITIMATE_CASTING      // the producer vouches the call is real and accurate
  OFFER_NO_PAYMENTS_OR_CONTRACTS  // the producer knows payment and contracts happen off ON-SET
  REPORT_GOOD_FAITH               // the reporter files in good faith
  PLAN_CONFIRMATION               // the plan change (stored by the plan step)
}

enum ConsentContextType { APPLICATION PROJECT BOOKING REPORT PLAN_CHANGE }   // PLAN_CHANGE: B4

model UserConsent {
  id          String     @id @default(cuid())
  userId      String     // → User, ON DELETE CASCADE
  doc         ConsentDoc // the kind
  version     String     // the version of the wording the app showed
  locale      String     // the account's language at the time
  acceptedAt  DateTime   @default(now())
  contextType ConsentContextType?   // what it was given for; NULL for Terms / Privacy
  contextId   String?               // that entity's id (no foreign key)

  @@index([userId, doc, acceptedAt])
  @@index([userId, acceptedAt(sort: Desc), id(sort: Desc)])   // the owner's list
}
```

- One row per tick, append-only, never updated. A CHECK (`UserConsent_context_pair_check`) keeps
  `contextType` and `contextId` both set or both NULL. Existing rows (Terms / Privacy) keep NULL in
  both; there is nothing to map.
- `contextId` has no foreign key: it points at a different table per type, and the record of what
  was agreed outlives the entity (a withdrawn application, a deleted project).
- `locale` is the account's stored language (`User.locale`, kept in sync by the app through
  `PATCH /v1/me/locale`) at the moment of the action, so the request carries no language.
- Why the existing table: the legal acceptances already have exactly this shape (kind, version,
  language, time, append-only), so one table holds every agreement a user gave and one read lists
  them. The two new columns are nullable and the new kinds are appended enum values.

### Kinds and versions

`CONSENT_TICK_VERSIONS` lists every version each tick kind has had (oldest first; the last is the
current one, `currentConsentVersion(kind)`). All start at `2026-12-21`. The app keeps the wording,
in English and Arabic, under each kind and version. When a wording changes, append a version and
ship the new text under it; never remove a version, so an older build can still record what it
showed. Terms / Privacy keep their own list (`KNOWN_LEGAL_VERSIONS`).

`CONSENT_KINDS_BY_ACTION` says which kinds each action takes:

| action | endpoint | kinds | context |
|---|---|---|---|
| `APPLY` | `POST /v1/roles/:roleId/applications` | `APPLY_AVAILABLE_FOR_DATES`, `APPLY_SHARE_PROFILE` | `APPLICATION`, the new application |
| `PROJECT_SUBMIT` | `POST /v1/projects/:id/submit` | `PROJECT_LEGITIMATE_CASTING` | `PROJECT`, the project |
| `BOOKING_ISSUE` | `POST /v1/applications/:id/book` | `OFFER_NO_PAYMENTS_OR_CONTRACTS` | `BOOKING`, the new booking |
| `REPORT` | `POST /v1/reports` | `REPORT_GOOD_FAITH` | `REPORT`, the new report |
| `PLAN_CHANGE` (B4) | `PUT /v1/me/plan` | `PLAN_CONFIRMATION` | `PLAN_CHANGE`, the new `PlanChange` row (only when the plan changes; see B4-plans.md) |

Adding a kind (the sign-up ticks, guardian consent): append it to `ConsentTickKindValues` and to
the Prisma enum `ConsentDoc` (with an `ALTER TYPE … ADD VALUE` migration), list its versions in
`CONSENT_TICK_VERSIONS`, then either allow it on an action above (and pass the context from that
action's transaction) or store it from its own endpoint with `recordActionConsents`.

## The `consents` input

```jsonc
"consents": [
  { "kind": "APPLY_AVAILABLE_FOR_DATES", "version": "2026-12-21" },
  { "kind": "APPLY_SHARE_PROFILE", "version": "2026-12-21" }
]
```

Optional on all four actions. Omitted or `[]`: nothing is stored and the action runs as before.
`POST /v1/projects/:id/submit` took no body; it now takes `{ "consents": [...] }`, and no body is
still accepted.

Checked at the input boundary (`actionConsentsInput(action)` in the shared DTO), before the
service runs, so nothing is written on a 400:

| problem | status | code |
|---|---|---|
| not an array, a malformed item, an empty or over-long string (kind 64, version 40), more than 10 items | 400 | `VALIDATION_FAILED` |
| an unknown kind, or a kind this action does not take (`TERMS`, another action's tick, `PLAN_CONFIRMATION`) | 400 | `CONSENT_KIND_NOT_ALLOWED`, `params.field` = `consents.<i>.kind` |
| a version the kind never had | 400 | `CONSENT_VERSION_UNKNOWN`, `params.field` = `consents.<i>.version` |
| the same kind twice | 400 | `VALIDATION_FAILED`, `params.field` = `consents.<i>.kind` (the repeat) |

The first problem found decides the code (the validation pipe's rule).

### Stored with the action, or not at all

The rows are written by `recordActionConsents` (`src/modules/consent/consent-write.ts`) inside the
transaction that writes the action, after the entity exists:

- apply: `ApplicationRepository.create`, after the application insert;
- submit: `ProjectRepository.submit`, after the DRAFT → PENDING_REVIEW write;
- send offer: `BookingRepository.issueInTransaction`, after the booking insert (under the
  application row lock);
- report: `ReportRepository.create`, after the report insert. The auto-priority bump of the
  subject's other open reports (the third open report raises them to HIGH) runs first in the same
  transaction, so a failed tick write undoes it too.

A request without ticks (old builds, or `[]`) takes the same write path as before this step: apply
and report write without a new transaction (report: bump, then insert), submit and send offer
through their transaction with nothing added.

So a refused action (any 4xx, including the in-transaction refusals such as an application that
stopped being shortlisted, or a lost unique race) stores nothing, and a failure to store the ticks
undoes the action (500). `POST /v1/reports` stays idempotent: a repeat that answers the reporter's
existing open report creates nothing and stores no new tick.

Submit is now guarded on DRAFT inside that transaction. Two concurrent submits of one draft used to
both write; now one moves the project (and stores its tick) and the others answer the usual 409
`PROJECT_INVALID_TRANSITION`. A project deleted while being submitted still answers 404, as before.

### Making ticks required later

Not required in this step: the live app sends none. Once every supported build sends them (a
minimum app version), add a required list per action beside `CONSENT_KINDS_BY_ACTION` and check it
in `actionConsentsInput`, answering 400 `CONSENT_REQUIRED` (a new code) when a required kind is
missing. Old builds would then be refused, so it ships with the forced update.

## `GET /v1/me/consents?cursor&limit`

TALENT or PRODUCER (`AUTH` scope): no token 401 `UNAUTHORIZED`, an ADMIN token 403 `FORBIDDEN`. A
read, so a suspended account may call it. `limit` 1 to 50, default 20 (400 `VALIDATION_FAILED`
outside it). Answers 200:

```jsonc
{
  "items": [
    {
      "id": "ck…",
      "kind": "APPLY_SHARE_PROFILE",
      "version": "2026-12-21",
      "locale": "ar",
      "acceptedAt": "2026-12-21T10:00:00.000Z",
      "context": { "type": "APPLICATION", "id": "ck_application" }
    },
    {
      "id": "ck…",
      "kind": "TERMS",
      "version": "2026-07-27-placeholder",
      "locale": "en",
      "acceptedAt": "2026-11-02T08:00:00.000Z",
      "context": null
    }
  ],
  "nextCursor": "eyJpZCI6…"   // null on the last page
}
```

- Only the caller's rows; there is no way to read another user's rows through the app API, and no
  admin read (there was no admin consent endpoint to extend).
- Order: `acceptedAt` desc, `id` desc. The cursor is a keyset on the last row's `(acceptedAt, id)`
  (base64url JSON `{id, sortValue}`); a malformed one, including a `sortValue` that is not an ISO
  UTC datetime with a four-digit year, is 400 `VALIDATION_FAILED`.
- `kind` grows over time (sign-up, guardian): a reader should show an unknown kind generically.

`POST /v1/me/consents` (Terms / Privacy re-acceptance) is unchanged. Every tick the app shows
belongs to an action, so no generic tick endpoint is added.

## Old app builds

They send no `consents`: every action answers as before, no response key is removed or renamed,
and they never call the new read.
