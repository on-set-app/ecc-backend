# Simplification 5 — talent Today: what the hub can and can't tell

Mobile's talent Today screen (build brief, step 5) reads `GET /v1/talents/me/hub`.

## New: `counters.pendingInvitations`

```
HubView.counters.pendingInvitations: number   // integer, >= 0
```

- Every pending invitation the talent can still act on, using the **same filter as `invitations`**:
  status PENDING, role not closed, project not deleted.
- **Not capped.** `invitations` lists at most `HUB_INVITATION_LIMIT` (5), newest first, so
  "N invitations to apply" must read this count, never `invitations.length`.
- Builds already on phones ignore the extra field; nothing else in `HubView` changed.

## Offers have no answer-by date

An offer (`Booking` with status ISSUED) has no expiry. Nothing stores a deadline, and no job
expires an offer after a time. It ends only through an event:
- the talent accepts or declines it;
- the producer cancels it;
- its application is withdrawn or rejected;
- an account closes;
- a block.
So `BookingView` has no `offerExpiresAt`. The card keeps "Offer · sent <issuedAt>".

## Bookings have no call time

No time of day is stored for a shoot. `Project.shootStart` / `shootEnd` and `shootDays` are
calendar days (Cairo), stored at `00:00Z` of the day. Roles and bookings have no time field
either. So `BookingView` has no `callTime`, and a row reads "Shoot Mon 4 Jan" without a time.
A call time would need a new field producers fill in, which the brief rules out.
