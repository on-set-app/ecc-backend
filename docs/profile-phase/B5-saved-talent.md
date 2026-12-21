# Talent profile phase B5: saved talent (producers)

Backend branch `feat/profile-b5-saved-talent`. Contract: B5 of the talent profile phase. Errors use
the usual problem+json envelope (`code`, `status`, `title`, `params`). Shared types live in
`src/shared/dto/saved-talent.ts` (exported from `@shared`).

What changes:
- New table `SavedTalent` (migration `20261219150500_saved_talent`, additive only).
- New `POST /v1/talents/:id/save`, `DELETE /v1/talents/:id/save` and
  `GET /v1/producers/me/saved-talent`, all PRODUCER only.
- `TalentPublicView.saved?: boolean` on a producer's view of a profile.
- New error code `SAVED_TALENT_LIMIT` (409).

Nothing else moves. The talent never sees a save: no notification, no event, no count, and no key on
any of the talent's own views.

## Data

```prisma
model SavedTalent {
  id         String   @id @default(cuid())
  producerId String   // → ProducerProfile, ON DELETE CASCADE
  talentId   String   // → TalentProfile,   ON DELETE CASCADE
  createdAt  DateTime @default(now())   // the savedAt

  @@unique([producerId, talentId])
  @@index([producerId, createdAt(sort: Desc), id(sort: Desc)])   // the list order
  @@index([talentId])
}
```

One row per (producer, talent) pair. A row is never removed because the talent became hidden from the
producer: it is left out of the list and shows again when the producer can open the profile again.
Erasing either account removes its rows (cascade).

## Who can call

All three routes are PRODUCER scope (`@RoleScope("PRODUCER")` + `@Roles("PRODUCER")`, like talent
search):

| caller | answer |
|---|---|
| no token | 401 `UNAUTHORIZED` |
| a TALENT or ADMIN token | 403 `FORBIDDEN` |
| a producer without a producer profile | save: what `GET /v1/public/talents/:id` answers them (403 `PRODUCER_NOT_APPROVED_FOR_SEARCH` on a PUBLIC profile, 404 `TALENT_PROFILE_UNAVAILABLE` on any other, 404 `NOT_FOUND` for a missing or deleted one); unsave: 200 `{ "saved": false }`; list: 404 `NOT_FOUND` ("Producer profile not found", as on `/v1/producers/me`) |
| a suspended producer | the usual 403 `ACCOUNT_SUSPENDED` on POST and DELETE (the list still reads) |

## `POST /v1/talents/:id/save`

`:id` is the `TalentProfile` id. Answers 200:

```jsonc
{ "saved": true, "savedAt": "2026-12-19T10:00:00.000Z" }
```

- **Same gate as opening the profile.** The save runs `TalentService.assertProducerMayViewById`, the
  gate `GET /v1/talents/:id` and `GET /v1/public/talents/:id` apply to a producer, so it refuses
  exactly when that read refuses, with the same status and code:
  - missing or deleted profile: 404 `NOT_FOUND`;
  - a block of this producer, a moderation hide, a minor without approved guardian consent, or a
    visibility that does not reach this producer (APPLICATIONS_ONLY or HIDDEN without a live
    application or accepted booking): 404 `TALENT_PROFILE_UNAVAILABLE`;
  - the search lock (no published project and no application from this talent): 403
    `PRODUCER_NOT_APPROVED_FOR_SEARCH`, or `PRODUCER_NOT_VERIFIED` for an unverified producer.
  The gate runs first, before the producer profile lookup, so a producer with no producer profile
  gets the read's answer too. It runs on every save, so a repeat save of a talent who since blocked
  the producer is refused too.
- **Idempotent.** Saving a talent already saved returns 200 with the original `savedAt`.
- **Races.** Saves run in one transaction behind a `FOR NO KEY UPDATE` lock on the producer row, so
  one producer's saves are serialised. The unique pair is the backstop: a save that loses to it
  answers the existing row. Concurrent saves never make a duplicate or a 500.
- **Cap.** `SAVED_TALENT_MAX = 500` saves the list would show. The count uses the list's own filter
  (`openableByProducer` for this producer), so a row the list leaves out does not count. A new save
  while the list holds 500 or more answers 409 `SAVED_TALENT_LIMIT` with `params: { max: 500 }`. The
  count runs inside the locked transaction, so two saves at 499 listable cannot both pass. A repeat
  save of a talent already saved is still the idempotent 200, at or past the cap.

## `DELETE /v1/talents/:id/save`

Answers 200 `{ "saved": false }`, always: also when nothing was saved, for an unknown id, for a
talent who has since blocked the producer, been hidden or been deleted, and for a producer without a
producer profile (nothing is written). No profile check runs.

## `GET /v1/producers/me/saved-talent?cursor&limit`

`limit` 1–50, default 20 (400 `VALIDATION_FAILED` outside it). Answers 200:

```jsonc
{
  "items": [
    {
      // every TalentSearchRow field, built by the search row mapper (toTalentSearchRow)
      "id": "ck_talent", "displayName": "Sara", "primaryPhotoUrl": "https://…-thumb.jpg",
      "categories": ["ACTOR"], "ageBucket": "25-34", "governorate": "Cairo", "city": "Cairo",
      "heightCm": 168, "lastActiveBucket": "this_week", "verified": false,
      "ratingAvg": null, "ratingCount": 0, "reel": { "durationSec": 42 },
      // plus
      "savedAt": "2026-12-19T10:00:00.000Z"
    }
  ],
  "nextCursor": "eyJpZCI6…"   // null on the last page
}
```

- **Order:** newest save first, `id` desc as the tie-break. The cursor is a keyset on the last row's
  `(createdAt, id)` (base64url JSON `{id, sortValue}`, the referral back office's shape), so a row
  unsaved or hidden between pages does not break paging. A malformed cursor is 400
  `VALIDATION_FAILED`, including a `sortValue` that is not an ISO UTC datetime with a four-digit year
  (`new Date` takes extended years such as `+200000-01-01…`, which Postgres cannot compare).
- **Left out** (rows stay saved): every talent this producer could not open right now, by the same
  rule as the profile read, applied in SQL (`openableByProducer` in `talent.repository.ts`, step for
  step with `assertProducerMayView`):
  1. a soft-deleted profile;
  2. a moderation hide, a minor without approved guardian consent, a talent who blocked this producer
     (`blockedProducers` holds the producer profile id);
  3. visibility: PUBLIC shows; APPLICATIONS_ONLY and HIDDEN show only with an application to one of
     this producer's roles that the talent has not withdrawn, or an accepted or completed booking;
  4. the search lock: a producer who has not unlocked talent search sees only talent who applied to
     them.
  Because the filter is in the query, a page is never short while more openable rows follow.
- Rows come back with their original `savedAt` once the talent unblocks, is unhidden, or changes
  visibility back, and count toward the cap again (Decision 2).
- Rows use the search row's media include (`TALENT_SEARCH_ROW_INCLUDE`: the primary image and the
  live showreel only), now shared by talent search and this list.

## `saved` on a profile

`TalentPublicView.saved?: boolean` (optional in the shared schema). Set for a producer viewer with
one lookup on the unique pair. The lookup starts inside the producer gate (`assertProducerMayView`)
once the producer and block checks pass, runs alongside the gate's remaining lookups (booking,
application, search lock), and is awaited only when the gate lets the producer in; a refusal answers
the gate's error. It is on `GET /v1/public/talents/:id`, `GET /v1/public/talents/by-slug/:slug` and
`GET /v1/talents/:id`. `GET /v1/public/talents/:id/credits` uses the profile read only as a gate, so
it calls `getPublicView(id, viewer, { withSaved: false })`: same access decision, no lookup.

| viewer | `saved` |
|---|---|
| a producer who may open the profile | `true` or `false` (their own save) |
| the owner (`/v1/talents/me` included), another talent, an admin, anonymous | key absent |

## Decisions

1. **A producer without a producer profile**, as the contract reads: the save answers exactly what
   the profile read answers that user (the gate runs before the producer lookup); the unsave answers
   200 `{ "saved": false }` ("unsaving always succeeds"); the list, one of the `/v1/producers/me*`
   routes, answers their 404 `NOT_FOUND` "Producer profile not found".
2. **The cap counts exactly what the list shows** (product decision from the mobile review). The
   count is the list's query (`openableByProducer`, search lock included) under the producer lock, so
   a producer never sees fewer than 500 in the list and is still refused. What follows:
   - The table can hold more than 500 rows for one producer; the rows past 500 are ones the list
     leaves out (block, moderation hide, visibility, soft delete, minor consent).
   - When such rows come back (an unblock, an unhide), the list can show more than 500. It shows all
     of them, and new saves are refused while it holds 500 or more; unsaving below 500 frees a slot.
   - A repeat save of a talent already saved stays the idempotent 200 at any count.
   - The count is heavier than a plain row count (it joins the talent and its applications and
     bookings for this producer), but it runs once per new save, inside the locked transaction, on at
     most a few hundred rows.
3. **The list applies the search lock (step 4) too**, so "listed" always means "the profile opens".
   In practice it never removes a row today: `canSearchTalent` never goes back to false, and the
   applicant relation counts withdrawn applications.
4. **Save and the list read the gate at different times.** A talent who blocks the producer a moment
   after the save's check is still saved; the list leaves it out and the save stays removable, which
   matches "rows stay saved while hidden".
5. **The producer lock is `FOR NO KEY UPDATE`**, like the talent block's lock on the talent row: the
   foreign-key checks of rows pointing at the producer take `FOR KEY SHARE`, which `FOR UPDATE` would
   block.
6. **The cap tests insert their rows in bulk** (three `createMany` statements, with hidden states
   mixed in where the test needs them) instead of a test seam, so they run against the real constant.
   The concurrent test holds `FOR UPDATE` on the producer row from outside until both saves wait on
   a lock, so it fails every time without the save's lock instead of only when the timing allows.
7. **Readiness on saved rows (B4).** Saved rows are built by `toTalentSearchRow` with the shared
   search include, so when B4 adds `tabReady` to search rows (and anything it needs to the include),
   saved rows carry it with no change here.

## Tests

- Unit: `src/modules/talent/saved/saved-talent.service.spec.ts` (gate first and passed through, also
  without a producer profile; idempotent savedAt; cap error and params; unsave never gated and 200
  without a profile; paging; cursor errors including extended years),
  `saved-talent.repository.spec.ts` (lock before the count, the count using the list filter with and
  without the search lock, existing row at the cap, cap, unique-violation backstop, keyset clause,
  search-lock clause), and in `talent.service.spec.ts` the `saved` flag per audience,
  the lookup running alongside the gate, a gate refusal winning over a failed lookup, and
  `withSaved: false`.
- Integration: `test/integration/saved-talent.spec.ts`: auth (401, 403 for talent and admin tokens,
  a producer without a producer profile on all three routes, own saves only), idempotent save and
  unsave, a six-way concurrent save, the cap at 500 listable (last slot, 409, idempotent at the cap,
  unsave frees a slot; 500 saved with 10 hidden lists 490 and takes saves up to 500 listable; 500
  listable plus hidden rows answers 409 and a repeat save 200; hidden rows coming back list all 510
  and keep saves refused until the list is under 500; two concurrent saves at 499 listable plus
  hidden rows), every refusal matching the profile read's status and code, order and keyset paging
  (equal timestamps, a cursor row unsaved between pages, limit validation), exclusions after the
  save (block through the real endpoint, moderation hide, delete, visibility, withdrawn application,
  minor consent) and their return with the original `savedAt`, no short pages, a parity check of
  list membership against the profile read for two producers (one behind the search lock) whose rows
  also cover booking statuses that do not count, relations with the other producer only, and a block
  of a third producer (each row was checked to fail with its clause removed), the `saved` flag per
  route and per audience (absent on all three profile routes for every non-producer viewer), no
  lookup on the credits drilldown, and no notification.
