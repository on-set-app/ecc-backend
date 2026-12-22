# UX phase B8: settings screens (support, general report, push) and offer extras

Backend branch `feat/ux-b8-settings`, stacked on B5 (`feat/ux-b5-consents`). Errors use the usual
problem+json envelope (`code`, `status`, `title`, `detail`, `params`). Shared types:
`src/shared/dto/support.ts`, `report.ts`, `notification.ts`, `booking.ts` and `safe-text.ts`
(exported from `@shared`).

What changes:
- `POST /v1/support`: "Contact support" from settings, stored in a new `SupportRequest` table, with
  an admin inbox under `/v1/admin/support-requests`.
- `POST /v1/reports` takes a `GENERAL` report ("Report a concern"): no subject, one of five
  reasons, required notes and a required good-faith tick. Two new reasons.
- `GET`/`PATCH /v1/me/notification-settings`: the account's push switch.
- `POST /v1/applications/:id/book` takes an optional reply-by day and usage terms; the talent can
  confirm attendance and mark the shoot done on their side.
- Four migrations, one per table (`20261221180000`–`20261221180300`), additive only.
- New error code `CONSENT_REQUIRED` (400).

Old app builds keep working: every new request key is optional, every new response key is an
addition, and no existing request needs anything new. See [Old app builds](#old-app-builds).

## Migration

Four files, one per existing table, so each holds its table's lock only for its own short
transaction (one transaction holding `Booking`, `Report` and `User` together could also deadlock
with an account deletion, which locks `User` and then reads `Booking`). Each starts with
`SET lock_timeout = '5s'` and only adds:

| file | change | stored values | notes |
|---|---|---|---|
| `20261221180000_ux_b8_settings` | `CREATE TYPE "SupportRequestStatus"`, `CREATE TABLE "SupportRequest"` (2 indexes, 2 foreign keys) | none | new table |
| `20261221180100_ux_b8_report_general` | `ReportReason` + `SUSPICIOUS_CASTING`, `PRIVACY_CONCERN`; `ReportSubjectType` + `GENERAL` | none | `ADD VALUE`, appended |
| `20261221180100_ux_b8_report_general` | `Report.subjectId` `DROP NOT NULL` | none rewritten | every existing row keeps its subject |
| `20261221180100_ux_b8_report_general` | CHECK `Report_subject_general_check`: `("subjectType"::text = 'GENERAL') = ("subjectId" IS NULL)` | none | added `NOT VALID`, then `VALIDATE`d in the same migration |
| `20261221180200_ux_b8_push_enabled` | `User.pushEnabled BOOLEAN NOT NULL DEFAULT true` | none | constant default: catalog-only, no rewrite |
| `20261221180300_ux_b8_booking_extras` | `Booking.replyBy DATE`, `usageTerms TEXT`, `talentAttendanceConfirmedAt`, `talentCompletedAt TIMESTAMP(3)` | none | nullable: catalog-only |

- The CHECK is hand-written (Prisma does not model CHECKs; `schema.prisma` carries a comment), so
  `prisma migrate diff` reports no drift. It compares the enum as text because `GENERAL` is added
  in the same transaction and Postgres refuses the new enum literal before its `ADD VALUE`
  commits.
- Safe for the revision still serving during the deploy: it writes a `subjectId` on every report
  (the four targeted types), so the CHECK holds for its writes; it never reads or writes the new
  columns or table, and its inserts get `pushEnabled = true` from the default.
- Rollback (code only, schema kept) is safe until the first `GENERAL` report, or a report with a
  new reason, is stored: the previous revision's Prisma client cannot read those rows (unknown
  enum value, NULL `subjectId`), so its admin report queue would fail on them. Ship the app build
  that sends them only once this revision is settled.
- Reverse steps are at the top of the first file (`20261221180000_ux_b8_settings`).

## Rate limits on stored rows

Support requests and `GENERAL` reports are limited per account by counting the account's own
stored rows over a sliding window (`src/common/rate-limit/stored-rate-limit.ts`), under a
per-account advisory lock taken in the insert's transaction, so parallel requests cannot all pass
the count. The API's request limiter (`@Throttle`) is not used for this: its counters live in one
instance's memory, reset on every deploy and are off outside production.

Over a limit the answer is the limiter's own shape, with the limiter's `Retry-After` and
`Cache-Control: no-store` headers (set by the exception filter for any `RATE_LIMITED` carrying
`params.retryAfterSeconds`):

```jsonc
// 429, Retry-After: 2843
{
  "code": "RATE_LIMITED",
  "status": 429,
  "title": "Too many requests",
  "detail": "Please try again in 2843 seconds.",
  "params": { "retryAfterSeconds": 2843 }
}
```

`retryAfterSeconds` is the time until the oldest counted row leaves the window that is full.

| what | limit |
|---|---|
| support requests | 3 in any hour and 10 in any 24 hours, per account |
| `GENERAL` reports | 5 in any 24 hours, per account (targeted reports are not counted) |

## Support requests

### `POST /v1/support`

Any signed-in mobile account (`AUTH` scope, no `@Roles`): no token 401, an ADMIN token 403. Once
UX phase B1 is in, an account that has not chosen its type yet can use it too (someone stuck in
sign-up may need help). A
write, so a suspended account gets 403 `ACCOUNT_SUSPENDED` (its body carries the appeal contact).

```jsonc
{ "subject": "Cannot upload my reel", "message": "The upload stops at 90%.\nAndroid 14." }
```

- `subject`: 3 to 120 characters, one line (line breaks become spaces).
- `message`: 10 to 2000 characters, line breaks kept (CRLF / CR / U+2028 / U+2029 become LF).
- Before trimming and the length check, control and invisible characters are stripped: `\p{Cc}`
  and `\p{Cf}` (bidi overrides and isolates, zero-width spaces and joiners, the BOM, soft hyphens).
  Tabs become spaces. A value made only of invisibles fails the minimum.
- Bounds: 400 `VALIDATION_FAILED` with `params.field`.
- Contact details (phone numbers, emails, handles, links) in either field are replaced with
  `[hidden]` by the platform's anti-leakage filter, and the row is `flagged` when anything was
  replaced.

201, the stored (redacted) values:

```jsonc
{
  "id": "ck…",
  "subject": "Cannot upload my reel",
  "message": "The upload stops at 90%.\nAndroid 14.",
  "status": "OPEN",
  "createdAt": "2026-12-22T10:00:00.000Z"
}
```

The app has no read of its own requests in this step, and the requester is not notified when an
admin resolves one (no notification type exists for it, and an installed build would not know a
new one).

### Admin

ADMIN only (`ADMIN` scope): no token 401, a talent or producer token 403.

`GET /v1/admin/support-requests?status=OPEN|RESOLVED&cursor&limit` (limit 1 to 50, default 20).
Oldest first (`createdAt`, then `id`), the order to work them in, like the reports queue. The
cursor is the last row's id (`encodeCursor`); a malformed one is 400.

```jsonc
{
  "items": [
    {
      "id": "ck…",
      "subject": "Cannot upload my reel",
      "message": "…",
      "flagged": false,
      "status": "OPEN",
      "createdAt": "2026-12-22T10:00:00.000Z",
      "resolvedAt": null,
      "resolvedBy": null,                       // { "userId", "email" } once resolved
      "resolutionNote": null,
      "requester": {
        "userId": "ck…",
        "role": "TALENT",
        "name": "Sara Adel",                    // talent display name / company name / legal name
        "email": "sara@example.com"             // null when the account has none
      }
    }
  ],
  "nextCursor": "eyJpZCI6…"                     // null on the last page
}
```

`GET /v1/admin/support-requests/:id`: one item in the same shape; 404 `NOT_FOUND` when unknown.

`POST /v1/admin/support-requests/:id/resolve` `{ "note"?: string ≤ 500 }`: 200 with the item.
Idempotent: the first call sets `status = RESOLVED`, `resolvedAt`, `resolvedBy` and the note, and
writes one AuditLog row (`action = "admin.support_request_resolve"`, `subjectType =
"support_request"`, `params.note`). A repeat (or a parallel twin) answers the request as it is,
keeping the first resolution, and writes nothing. There is no reopen.

A deleted account's requests go with it (`ON DELETE CASCADE`); a deleted admin leaves
`resolvedBy` NULL (`ON DELETE SET NULL`).

### Control Room

`GET /v1/admin/metrics/queues` gains an optional `openSupportRequests` (a count of OPEN requests,
one indexed query). It is a separate number, not an entry in `queues`: a support request has no
SLA or priority, and the admin app keys its queue cards on the four queue keys. Resolving a
request clears the metrics cache like the other queue decisions; it is not counted as a moderation
decision in team metrics.

## General reports

`POST /v1/reports` takes a fifth subject type:

```jsonc
{
  "subjectType": "GENERAL",
  "reason": "SUSPICIOUS_CASTING",
  "notes": "A casting call asked me to pay for an audition slot.",
  "consents": [{ "kind": "REPORT_GOOD_FAITH", "version": "2026-12-21" }]
}
```

The input is a union on `subjectType`:
- the four targeted types (`TALENT_PROFILE`, `PRODUCER_PROFILE`, `PROJECT`, `MESSAGE`) take exactly
  what they took before: `subjectId` required, any reason, optional notes, optional tick;
- `GENERAL` takes no `subjectId` (sending one, even `null`, is 400 `VALIDATION_FAILED` on
  `subjectId`), one of five reasons, notes of 10 to 1000 characters after trimming, and the
  `REPORT_GOOD_FAITH` tick at a known version.

| settings screen label | `reason` |
|---|---|
| Suspicious casting | `SUSPICIOUS_CASTING` |
| Harassment or inappropriate contact | `HARASSMENT` |
| Misleading profile | `FAKE_PROFILE` |
| Privacy concern | `PRIVACY_CONCERN` |
| Other | `OTHER` |

| problem | status | code |
|---|---|---|
| a `subjectId`, a reason outside the five, notes missing / short / long | 400 | `VALIDATION_FAILED` (`params.field`) |
| no `REPORT_GOOD_FAITH` tick (missing or `[]`) | 400 | `CONSENT_REQUIRED`, `params.field = "consents"` |
| the tick at an unknown version, another action's tick | 400 | B5's `CONSENT_VERSION_UNKNOWN` / `CONSENT_KIND_NOT_ALLOWED` |
| over 5 in 24 hours | 429 | `RATE_LIMITED` (above) |

201 with the usual `ReportView`, `subjectId: null`. The report row and the tick row
(`UserConsent`, `contextType = REPORT`, `contextId` = the report id) are written in one
transaction with the limit check; a refused report stores neither.

- Notes go through the same filter as a targeted report's: invisible and bidi characters are
  stripped first (so a phone split by zero-width spaces is still caught; notes made only of them
  are too short), then contact details become `[hidden]` and the report is `flagged`. Targeted
  report notes are stripped the same way now (a note left blank by it is no note, as before).
  Stored text can be longer than the limits, since each hidden match becomes `[hidden]` after the
  length check (as offer notes always have): do not cap what you display.
- Priority comes from the reason alone (`generalReportPriority` in `report-rules.ts`):
  `SUSPICIOUS_CASTING` files HIGH, the rest NORMAL. There is no subject, so no subject count, no
  bump of other reports and no "one open report per subject" dedup: the daily limit bounds them
  instead (the unique index treats NULL subjects as distinct).
- The two new reasons are GENERAL's only: a targeted report with either is 400
  `VALIDATION_FAILED` on `reason`. A repeat targeted report answers with the open one, reason and
  all, so a reason an installed build does not know could otherwise reach it (the same account
  reporting the same subject from a new build first). Opening them to targeted reports later is a
  one-line change once installed builds know them.

### Admin

- `GET /v1/admin/reports` and `GET /v1/admin/reports/:id` show a GENERAL report with
  `subjectType: "GENERAL"`, `subjectId: null` and `subject: null` (no preview). The admin app must
  handle `subject: null` before a mobile build sends GENERAL.
- `POST /v1/admin/reports/:id/resolve`: `DISMISS` works (and notifies the reporter, as today).
  `RESOLVE_HIDE_SUBJECT` and `RESOLVE_WARN` act on a subject (warn notifies its owner), so on a
  GENERAL report they are 400 `VALIDATION_FAILED` with `params = { field: "action", subjectType:
  "GENERAL", allowed: ["DISMISS"] }`, and nothing is written. A GENERAL report therefore always
  ends DISMISSED; acting on what it describes happens through the existing admin tools.
- `GET /v1/admin/users/resolve?subjectType&subjectId` (the "Open subject" lookup) takes the four
  targeted types only.

`ReportView.subjectId` and `AdminReportView.subjectId` are `string | null`; `AdminReportView.subject`
is nullable.

## Push switch

`GET /v1/me/notification-settings` → `{ "pushEnabled": true }`
`PATCH /v1/me/notification-settings` `{ "pushEnabled": false }` → `{ "pushEnabled": false }`

Any signed-in mobile account (`AUTH` scope): no token 401, an ADMIN token 403. `pushEnabled` must
be a boolean (400 otherwise). The PATCH is a write, so a suspended account gets 403
`ACCOUNT_SUSPENDED`; the GET works. Default `true` for every account, new and existing.

With push off:
- no push of any kind is sent to the account. The filter sits in the one read every fan-out uses
  (`DeviceTokenRepository.listLiveForUsers`: `user.pushEnabled = true`, in the same query, so no
  extra query per user). A batch skips that account and still pushes everyone else;
- bell rows are written as before, and the unread count and badge read them as before;
- device tokens stay registered and live (`POST /v1/me/devices` keeps working), so switching back
  on pushes again at once.

## Offer and booking extras

### `POST /v1/applications/:id/book`

Two optional keys:

```jsonc
{ "note": "…", "replyBy": "2027-01-05", "usageTerms": "Web and TV in Egypt, two years." }
```

- `replyBy`: a Cairo calendar day, `YYYY-MM-DD` (a datetime is 400). From today (Cairo) up to and
  including the shoot's first day when the project has a `shootStart`. Otherwise 400
  `VALIDATION_FAILED` with `params.field = "replyBy"` (and `today` or `shootStart`). Stored as a
  DATE.
- `usageTerms`: free text, invisible characters stripped as for support requests, trimmed, at
  most 1000 (400 over it); contact details redacted like the offer note. Blank means not set.

Informational only: nothing expires, no status changes, no sweeper or reminder. The offer can be
accepted or declined after its reply-by day as before.

### `BookingView` (both sides, every booking read and the thread offer card)

```jsonc
{
  // … every existing key, unchanged …
  "replyBy": "2027-01-05",                         // null when not set
  "replyByPassed": false,                          // true once that Cairo day has ended
  "usageTerms": "Web and TV in Egypt, two years.", // null when not set
  "talentAttendanceConfirmedAt": null,             // ISO datetime once confirmed
  "talentCompletedAt": null                        // ISO datetime once the talent marked it done
}
```

### `POST /v1/bookings/me/:id/confirm-attendance` `{}`

The booked talent (`TALENT` scope; a producer token 403; someone else's or an unknown booking 404,
as for the other talent booking actions). ACCEPTED only; otherwise 409
`BOOKING_INVALID_TRANSITION`. A booking closed by a block answers 403 `BOOKING_CLOSED`. Sets
`talentAttendanceConfirmedAt` and answers 200 with the booking. Idempotent: a repeat answers the
first time and writes nothing, even if the booking has moved on since. No status change, no event,
no notification (there is no generic "booking updated" notification type to reuse, and a new type
would show as unknown on installed builds); the producer sees it on the booking.

### `POST /v1/bookings/me/:id/complete` `{}`

The talent's side of "the shoot is done". Same access and errors as confirm-attendance, plus the
producer's date rule: when the project has dates, the last shoot day (`shootEnd`, else
`shootStart`) must have ended in Cairo, else 409 `BOOKING_INVALID_TRANSITION` with
`params.shootEnd`; a project without dates is allowed. Sets `talentCompletedAt` only and is
idempotent the same way. The path is under `/me` because `POST /v1/bookings/:id/complete` is the
producer's.

It does not change the status, `completedAt`, the producer's complete or the 7-day auto-complete,
and it does not unlock rating: ratings still need `COMPLETED`. An ACCEPTED booking can still be
cancelled by the producer after the shoot (the auto-complete grace exists for that), and a rating
must not hang off a booking that ends CANCELLED, nor feed the producer's public rating. The
auto-complete still unlocks rating within 7 days of the shoot. See the open question in the PR.

## Old app builds

- They never call the new routes and never send `GENERAL`, the new reasons, `replyBy` or
  `usageTerms`; everything they send answers exactly as before.
- New response keys only: `BookingView` gains five keys; `GET /v1/admin/metrics/queues` gains
  `openSupportRequests`. `ReportView.subjectId` can be `null`, but only on a GENERAL report, which
  only the reporter (a new build) and the admin app see.
- The push switch defaults to on, so nothing changes for anyone who never touches it.
- A targeted report with a missing `subjectId` still answers 400 `VALIDATION_FAILED`; an unknown
  `subjectType` too (the message text differs: it is a union now).

## Admin app

Needs, before a mobile build sends GENERAL reports: handle `subject: null` and
`subjectId: null` in the report queue and drawer, offer only Dismiss on a GENERAL report, and label
`GENERAL`, `SUSPICIOUS_CASTING` and `PRIVACY_CONCERN`. New: a support inbox on the three admin
routes above, and the `openSupportRequests` count on the Control Room. Mirror the DTOs with
`yarn sync:shared`.
