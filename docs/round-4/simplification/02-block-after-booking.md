# Round 4 simplification 02: blocking after a booking (backend ↔ mobile contract)

Written by the backend on 2026-12-18. It answers `SET3-CONTRACT.md` open question 1 and replaces
the parts of `SET3-CONTRACT.md` §4.2 that it names. Everything else in §4 is unchanged.

Error envelope and conventions are as in `SET1-CONTRACT.md` (`code` + `params`). Every change is
additive on the wire. Older builds keep working: they ignore the new fields. The two new error
codes are ordinary `403`s, and the producer's thread send now answers an existing code (§8).

The product owner's answers of 2026-12-18 are built in: the talent's credits keep the booking,
the producer's Booked folder matches the booked count, the admin block row counts cancelled
bookings, a cancelled booking frees its seat, a talent can't apply to a producer they blocked
(§2.4), and legacy bookings with no shoot dates are cancelled by a block.

## 1. The rule
Only a talent can block a producer, as before. Producers still can't (`POST /v1/talents/me/block`
and the new preview both answer `403` to a producer).

When a talent blocks a producer, inside the block transaction:

- **Upcoming confirmed bookings are cancelled.** Every `ACCEPTED` booking between the two whose
  shoot has not ended becomes `CANCELLED`, recorded as cancelled by the block. "Ended" is the
  rule the completion gate already uses: the last shoot day is `shootEnd`, or `shootStart` for a
  one-day shoot, and the shoot has ended once that Cairo day is over. A legacy project with no
  dates has not ended, so its booking is cancelled too (confirmed by the product owner).
  A cancelled booking frees its role's headcount seat, so another talent's offer on that role
  can be accepted.
- **Bookings whose shoot has ended stay as they are** (`ACCEPTED` or `COMPLETED`). They are read
  only while the block lasts.
- The rest of the §4.2 cascade is unchanged: applications withdrawn, `ISSUED` offers declined,
  invitations declined, threads closed.

While the block lasts, **no booking action works for either side** on any booking between them
(§4). Reads still work. The producer is told neutrally that the booking was cancelled (§5) and
never learns of the block.

## 2. Endpoints

### 2.1 `POST /v1/talents/me/block`: the response gains `cancelledBookings`
`cancelledBookings` is a **number**: how many `ACCEPTED` bookings this block cancelled. It is
not a list. It is usually `0`, and `0` on a repeat block.
```jsonc
// 200
{
  "withdrawnApplications": 1,
  "declinedBookings": 0,
  "cancelledBookings": 1,      // new: a count
  "declinedInvitations": 0,
  "closedThreads": 2,
  "reportId": null
}
```

### 2.2 New: `GET /v1/talents/me/block-preview?producerId=…`
Talent only. It returns what a block on that producer would cancel if it ran now. The filter is
the cascade's own, so the list is exactly what the block would then cancel. The soonest shoot
comes first. It changes nothing.
```jsonc
// GET /v1/talents/me/block-preview?producerId=prod_123   → 200
{
  "producerId": "prod_123",
  "cancelsBookings": [
    {
      "bookingId": "bk_9",
      "projectTitle": "Nile Ad",
      "roleTitle": "Lead",
      "shootStart": "2027-01-10T00:00:00.000Z",   // nullable
      "shootEnd": "2027-01-12T00:00:00.000Z"      // nullable
    }
  ]
}
```
- An empty `cancelsBookings` means the block cancels nothing.
- An unknown producer id gives an empty list (`200`), never an error, so the preview reveals
  nothing about which producers exist.
- Errors:
  - `400 VALIDATION_FAILED` when `producerId` is missing or blank;
  - `403` for a producer or any non-talent caller.

### 2.3 `DELETE /v1/talents/me/block/:producerId` (unblock): nothing reopens
This **replaces QA 2026-11-02 N-3** (the unblock used to reopen the threads the block closed).

- Cancelled bookings stay `CANCELLED`.
- Closed threads stay closed and archived, and the producer's posts still answer `409 THREAD_CLOSED`.
- Withdrawn and declined items stay as they are.
- What reopens: actions on bookings the block left alone (shoot ended), because they are only
  closed while the block lasts. Their `closed` reads `false` again.
- `closedByBlock` reads `false` after the unblock, even though the thread stays closed.
- The unblock sends no events and no notices.

### 2.4 `POST /v1/roles/:roleId/applications`: no applying to a producer you blocked
While a talent has blocked a producer, their application to any of that producer's roles is
refused. Only the talent sees this answer, so it names the block:
```jsonc
// 403
{
  "code": "APPLICATION_NOT_ALLOWED",           // existing code
  "title": "You blocked this producer",
  "detail": "Unblock them to apply to their roles.",
  "params": { "reason": "PRODUCER_BLOCKED" }   // new: handle this one
  // type, status, requestId, timestamp as usual
}
```
- Mobile handles `code === "APPLICATION_NOT_ALLOWED"` with `params.reason === "PRODUCER_BLOCKED"`:
  say they blocked this producer and point to Blocked accounts to unblock. Other
  `APPLICATION_NOT_ALLOWED` answers carry no `params.reason`, as before.
- It is checked after the role-open check, so a closed role still answers `ROLE_NOT_OPEN` first.
- Nothing is created. After an unblock the talent can apply again.
- Other producers' roles are not affected.

## 3. New and changed fields

### 3.1 `BookingView`
`BookingView` is returned by:
- `GET /v1/bookings`, `GET /v1/bookings/:id`, and the write responses (producer);
- `GET /v1/bookings/me`, `GET /v1/bookings/me/:id`, and the write responses (talent);
- the thread offer card `ThreadDetailView.booking` (both sides).

| Field | Type | Audience | Meaning |
|---|---|---|---|
| `closed` | `boolean` | both, same value | `true` while the booking's talent has blocked its producer. Every action answers `403 BOOKING_CLOSED`, so the app hides them. It says nothing about why. `false` again after an unblock. |
| `cancelReasonCode` | `"BLOCKED" \| null` | talent only | `"BLOCKED"` on a `CANCELLED` booking that the talent's block cancelled. Always `null` for the producer. A block cancel also leaves `cancellationReason` `null`. |
| `cancelledByViewer` | `boolean` | both, per reader | `true` only when the reader's own action cancelled the booking (see the table below). The app says "You cancelled this booking" only when it is true. |

`cancelledByViewer` by who cancelled:

| Cancelled by | Producer reads | Talent reads |
|---|---|---|
| Producer: cancel route, or a reject / un-shortlist that cancelled an `ISSUED` offer | `true` | `false` |
| Talent: withdrawing an application with an `ISSUED` offer | `false` | `true` |
| Talent's block | `false` | `false` (and `cancelReasonCode: "BLOCKED"`) |
| Platform: account closure, minor-roles cleanup | `false` | `false` |
| Older rows the backfill could not attribute (§7) | `false` | `false` |
| Any booking not `CANCELLED` | `false` | `false` |

### 3.2 `ThreadView` and `ThreadDetailView`
These are returned by `GET /v1/threads/me` (inbox) and `GET /v1/threads/:id`.

| Field | Type | Audience | Meaning |
|---|---|---|---|
| `closedByBlock` | `boolean` | talent only | `true` only when the reader is the talent and they have blocked this producer. The app says "You blocked this producer". Always `false` for the producer, who sees `state: CLOSED`, `closedAt` and "This conversation is closed". It is derived at read time, so it is `false` again after an unblock (the thread stays closed). |

The offer card in `ThreadDetailView.booking` now uses the reader's side for `cancelReasonCode` and
`cancelledByViewer`. The shoot address stays hidden on the card, as before.

### 3.3 New error codes
| Code | Status | Title / detail |
|---|---|---|
| `BOOKING_CLOSED` | 403 | "This booking is closed" / "No changes can be made to this booking." |
| `APPLICATION_CLOSED` | 403 | "This application is closed" / "No changes can be made to this application." |

Both are neutral on purpose. They are the same for both sides and never mention a block.

### 3.4 New enum value
`NotificationType` gains `PRODUCER_BOOKING_CANCELLED` (§5).

## 4. `403 BOOKING_CLOSED`: routes
Each route below answers `403 BOOKING_CLOSED` while the booking's talent has blocked its
producer, whatever the booking's status. The check runs before the status check, so a cancelled
booking answers `BOOKING_CLOSED` during a block and `409 BOOKING_INVALID_TRANSITION` after an
unblock. It is checked again inside the transaction, so a block that lands mid-request still
wins.

| Route | Side |
|---|---|
| `POST /v1/applications/:id/book` (new offer) | producer |
| `POST /v1/bookings/:id/cancel` | producer |
| `POST /v1/bookings/:id/complete` | producer |
| `POST /v1/bookings/:id/accept` | talent |
| `POST /v1/bookings/:id/decline` | talent |
| `POST /v1/bookings/:id/paid-attestation` | talent |
| `POST /v1/bookings/:bookingId/rating` | both |

Reads keep working for both sides: `GET /v1/bookings`, `GET /v1/bookings/:id`,
`GET /v1/bookings/me`, `GET /v1/bookings/me/:id` and `GET /v1/bookings/:bookingId/ratings`.
Auto-complete skips closed bookings.

## 5. Producer notice: `PRODUCER_BOOKING_CANCELLED`
- There is one notice per booking the block cancelled, as push and in-app. It is `INSTANT`
  priority, like the other booking outcomes.
- `subjectType: BOOKING` with the booking id; `actionRoute: /applications/:applicationId`.
- A project that gets this notice does **not** also get `TALENT_UNAVAILABLE`, so there is one
  notice per project, never two. Other projects the block changed still get `TALENT_UNAVAILABLE`
  as in §4.2.
- The copy is neutral: it says the booking was cancelled, never why.

| Locale | Title | Body |
|---|---|---|
| en | Booking cancelled | Your booking of {talent} for {role} on {project} was cancelled. |
| ar | الحجز اتلغى | حجز {talent} لدور {role} في {project} اتلغى. |

The talent gets no notice. They did the block, and their block response already carries the count.

## 6. Producer actions on that talent's applications
While the talent has blocked the producer, the producer can still read the talent's applications
but can't change them. Every answer is neutral.

| Producer route | Answer while blocked |
|---|---|
| `GET /v1/projects/:projectId/applications` | works; `?folder=booked` leaves this talent out, to match the booked count (§9) |
| `GET /v1/applications/:id` | works (unchanged) |
| `POST /v1/applications/:id/shortlist` | `403 APPLICATION_CLOSED` |
| `POST /v1/applications/:id/unshortlist` | `403 APPLICATION_CLOSED` |
| `POST /v1/applications/:id/reject` | `403 APPLICATION_CLOSED` |
| `POST /v1/applications/reject` (bulk) | `200`; that talent's ids come back as `SKIPPED`; the rest are rejected as usual |
| `POST /v1/applications/:id/book` | `403 BOOKING_CLOSED` (§4) |
| `GET /v1/applications/:applicationId/notes` | works (unchanged) |
| `POST /v1/applications/:applicationId/notes` | `403 APPLICATION_CLOSED` |
| `DELETE /v1/applications/:applicationId/notes/:noteId` | works: the producer's own private notes |
| `POST /v1/applications/:id/tape-requests`, `GET …/tape-requests` | unchanged; self-tape is being removed in a separate change |
| `POST /v1/projects/:id/applications/seen` | unchanged: it only clears the producer's own "N new" |
| `POST /v1/projects/:id/reopen-applications` | unchanged: it acts on the role, not on one talent |
| `POST /v1/invitations` | `404 NOT_FOUND` "Talent not found" (unchanged) |
| `POST /v1/threads/:id/messages` | `409 THREAD_CLOSED` (was `403 THREAD_BLOCKED`, §8) |
| `GET /v1/talents/:id` (talent profile) | `404 TALENT_PROFILE_UNAVAILABLE` (unchanged) |

Shortlist, un-shortlist and reject answer `APPLICATION_CLOSED` whatever the application's status,
so the error never depends on what the block did to it. After an unblock they work again on what
is left: withdrawn stays withdrawn.

## 7. Data: who cancelled a booking
`Booking.cancelReasonCode` (enum `BookingCancelReason`: `PRODUCER | TALENT | BLOCKED | SYSTEM`)
is set on every cancel from now on. It is server-side only. The wire shows it through
`cancelledByViewer`, and as `cancelReasonCode: "BLOCKED"` for the talent.

Older `CANCELLED` rows were backfilled as far as the data allows:
- A row with a `cancellationReason` or an `acceptedAt` → `PRODUCER`. Only the producer's cancel
  route writes a reason, and only it can cancel an `ACCEPTED` booking.
- A row whose application's producer-cancel counter equals its number of cancelled bookings →
  `PRODUCER`.
- Everything else stays `null` and reads `cancelledByViewer: false` for both sides. That covers
  offers cancelled by a withdrawal, a reject or an account closure, which the old data can't tell
  apart.

## 8. What the app shows (mobile names the strings)
- **Thread, talent:** when `closedByBlock` is `true`, show "You blocked this producer" in place of
  the composer.
- **Thread, producer:** a closed thread (`state: CLOSED`) shows "This conversation is closed".
  Never mention a block.
- **Thread, both sides:** when the thread is closed, hide the `BookingOfferCard` actions and the
  context bar's "View profile".
- **Booking actions:** hide every action when `booking.closed` is `true`. If one is sent anyway,
  it answers `403 BOOKING_CLOSED`: show a neutral "This booking is closed".
- **Cancelled booking:**
  - When `cancelledByViewer` is `true`: "You cancelled this booking".
  - For the talent, when `cancelReasonCode === "BLOCKED"`: say it was cancelled because they
    blocked the producer.
  - Otherwise: "This booking was cancelled".
- **Block sheet:** call the preview when the sheet opens.
  - When `cancelsBookings` is not empty, replace `block.sheet.happens.bookingsStay` ("Confirmed
    bookings stay as they are.") with a warning that the upcoming booking with them will be
    cancelled. A list can name `projectTitle`, `roleTitle` and the dates.
  - When it is empty, drop the line, or keep a neutral one about past bookings staying as they
    are.
  - Mobile picks the key and the en/ar copy.
- **Producer's application screens:** shortlist, reject and note actions on that talent answer
  `403 APPLICATION_CLOSED`. Show a neutral "This application is closed".
- **Talent's apply button:** applying to a role of a producer they blocked answers
  `403 APPLICATION_NOT_ALLOWED` with `params.reason: "PRODUCER_BLOCKED"` (§2.4). Say they
  blocked this producer, with a way to Blocked accounts.
- **Thread send, producer:** posting into a block-closed thread now answers `409 THREAD_CLOSED`
  (it was `403 THREAD_BLOCKED`, which gave the block away). The talent still gets
  `403 THREAD_BLOCKED`. Both codes already exist: `THREAD_CLOSED` is the one an archived thread
  already answers.

## 9. Booked counts
Blocked or cancelled bookings no longer count as booked anywhere a producer sees:
- project and role stats `booked`;
- the producer's lifetime `rolesCast` and `talentBooked`;
- the public productions list and its total;
- the contact-reveal check, "has an accepted booking with this producer";
- the producer's "Booked" applications folder (`GET /v1/projects/:projectId/applications?folder=booked`),
  so the list matches the count. The other folders, and the list with no folder, are unchanged.

The rating reminder for an ended booking between a blocked pair is not sent.

Decided by the product owner (2026-12-18):
- The talent's own credits keep the booking: the talent did the shoot.
- A booking the block cancelled frees its role's headcount seat (§1). An ended booking the block
  left alone still holds its seat.

Unchanged:
- The producer's bookings list still shows the booking, marked `closed`.
- The admin metrics funnel.

## 10. Admin: the block row counts cancelled bookings
`GET /v1/admin/talent-blocks` rows gain `cascade.cancelledBookings`: the `ACCEPTED` bookings the
block cancelled, totalled over the block's requests like the other counts.
- A block made before this change that already had counts shows `0`. That is exact: no block
  cancelled a booking before.
- A block from before the counts were kept still shows `cascade: null`.
- The database CHECK `TalentProducerBlock_cascade_counts` now covers all five counts.

