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
| a producer without a producer profile | 404 `NOT_FOUND` ("Producer profile not found", as on `/v1/producers/me`) |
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
  The check runs on every save, so a repeat save of a talent who since blocked the producer is
  refused too.
- **Idempotent.** Saving a talent already saved returns 200 with the original `savedAt`.
- **Races.** Saves run in one transaction behind a `FOR NO KEY UPDATE` lock on the producer row, so
  one producer's saves are serialised. The unique pair is the backstop: a save that loses to it
  answers the existing row. Concurrent saves never make a duplicate or a 500.
- **Cap.** `SAVED_TALENT_MAX = 500` rows per producer. The 501st save answers
  409 `SAVED_TALENT_LIMIT` with `params: { max: 500 }`. The count runs inside the locked transaction,
  so two saves at 499 cannot both pass. A repeat save at the cap is still the idempotent 200.

## `DELETE /v1/talents/:id/save`

Answers 200 `{ "saved": false }`, always: also when nothing was saved, for an unknown id, and for a
talent who has since blocked the producer, been hidden or been deleted. No profile check runs.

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
  unsaved or hidden between pages does not break paging. A malformed cursor is 400.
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
  visibility back.
- Rows use the search row's media include (`TALENT_SEARCH_ROW_INCLUDE`: the primary image and the
  live showreel only), now shared by talent search and this list.

## `saved` on a profile

`TalentPublicView.saved?: boolean` (optional in the shared schema). Set in `TalentService.viewFor`
for a producer viewer, after the producer gate passes, with one lookup on the unique pair. So it is on
`GET /v1/public/talents/:id`, `GET /v1/public/talents/by-slug/:slug` and `GET /v1/talents/:id`:

| viewer | `saved` |
|---|---|
| a producer who may open the profile | `true` or `false` (their own save) |
| the owner (`/v1/talents/me` included), another talent, an admin, anonymous | key absent |

## Decisions

1. **No producer profile is 404 `NOT_FOUND`**, the "Producer profile not found" answer of the
   `/v1/producers/me*` routes, checked before the profile gate. (Talent search answers 403
   `PRODUCER_PROFILE_REQUIRED` instead; the task named the `/producers/me` behaviour.)
2. **Every row counts toward the cap**, shown or not. The cap bounds the table; counting only openable
   rows would make the count as costly as the list and let the table grow past 500. The cost: a
   producer at the cap with some rows left out sees fewer than 500 in the list and must unsave a
   visible one (an unsave by id also works on a hidden row). With a cap of 500 this should be rare;
   revisit if it is not.
3. **The list applies the search lock (step 4) too**, so "listed" always means "the profile opens".
   In practice it never removes a row today: `canSearchTalent` never goes back to false, and the
   applicant relation counts withdrawn applications.
4. **Save and the list read the gate at different times.** A talent who blocks the producer a moment
   after the save's check is still saved; the list leaves it out and the save stays removable, which
   matches "rows stay saved while hidden".
5. **The producer lock is `FOR NO KEY UPDATE`**, like the talent block's lock on the talent row: the
   foreign-key checks of rows pointing at the producer take `FOR KEY SHARE`, which `FOR UPDATE` would
   block.
6. **The cap test inserts 499 rows in bulk** (three `createMany` statements) instead of a test seam,
   so it runs against the real constant.
7. **Readiness on saved rows (B4).** Saved rows are built by `toTalentSearchRow` with the shared
   search include, so when B4 adds `tabReady` to search rows (and anything it needs to the include),
   saved rows carry it with no change here.

## Tests

- Unit: `src/modules/talent/saved/saved-talent.service.spec.ts` (gate pass-through, 404 without a
  profile, idempotent savedAt, cap error and params, unsave never gated, paging and cursor errors),
  `saved-talent.repository.spec.ts` (lock, existing row at the cap, cap, unique-violation backstop,
  keyset clause, search-lock clause), and the `saved` flag per audience in `talent.service.spec.ts`.
- Integration: `test/integration/saved-talent.spec.ts`: auth (401, 403 for talent and admin tokens,
  404 without a producer profile, own saves only), idempotent save and unsave, a six-way concurrent
  save, the cap at 500 (last slot, 409, idempotent at the cap, unsave frees a slot, two concurrent
  saves at 499, hidden rows count), every refusal matching the profile read's status and code, order
  and keyset paging (equal timestamps, a cursor row unsaved between pages, limit validation),
  exclusions after the save (block through the real endpoint, moderation hide, delete, visibility,
  withdrawn application, minor consent) and their return with the original `savedAt`, no short
  pages, a parity check of list membership against the profile read for two producers (one behind
  the search lock), the `saved` flag per route and per audience, and no notification.
