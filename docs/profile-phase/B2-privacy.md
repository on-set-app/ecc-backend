# Profile phase B2: producer privacy

Contract: talent profile phase, section B2. No migration and no database change.

## What changed

1. `bloodType`, `maritalStatus`, `educationLevel` and `allergies` are now **absent** from every
   non-owner talent view. Before, they were sent as `null` to producers, admins, anonymous callers
   and other talents. The owner's own reads still carry all four.
2. `BookingView.talentAllergies` is new. `GET /v1/bookings/:id` carries it for that booking's
   producer while the booking is `ACCEPTED`.

## Rules

### Talent views (`TalentPublicView`)

| Audience | The four keys |
| --- | --- |
| OWNER (`GET/POST/PATCH /v1/talents/me`, `PATCH /v1/talents/me/privacy`, the owner's own read of `/v1/public/talents/:id`, by slug and `/v1/talents/:id`) | present, value or `null` |
| CASTING (producer past the gates, with or without `revealWeight` / `revealContact`; admin) | absent |
| PUBLIC (anonymous, another talent) | absent |

- In `src/shared/dto/talent.ts` the four keys are `.nullable().optional()`.
- In `src/modules/talent/talent.mapper.ts`, `ownerOnlyEmpty()` no longer emits them. They were never on
  the N-6 allow-list (`SHARED_KEYS`), so the non-owner views leave them out.
- The other owner-only keys behave as before. `scars` and `tattooLocation` are `null`, `fears` and
  `missingItems` are `[]`, `weightKg` is revealed by `revealWeight`, and `socialLinks` by
  `revealContact`.

### Other producer-facing payloads (audit)

I searched `src/` for `bloodType|maritalStatus|educationLevel|allergies` and for every caller of
`toTalentPublicView`. Outside the talent module (mapper, service write paths, completeness weights)
and the shared DTOs, nothing reads these columns. Every other payload maps talent fields one by one
and never includes these four:

| Payload | Where | Talent fields |
| --- | --- | --- |
| Talent search rows (`GET /v1/talents`) | `toTalentSearchRow` | compact row, none of the four |
| Applicant list and detail (`GET /v1/projects/:id/applications`, `GET /v1/applications/:id`) | `application.mapper.ts` `toTalentPreview` | compact preview, none of the four |
| Client link, producer JSON (`/v1/client-links/...`) | `client-link.mapper.ts` | name and photo only |
| Client link, public HTML (`/p/:token`) | `client-link.repository.ts` `PUBLIC_TALENT_SELECT` | none of the four is selected from the database |
| Invitations | `invitation.mapper.ts` | `talentId` only |
| Thread headers | `messaging.mapper.ts` | id, display name, avatar |
| Bookings | `booking.mapper.ts` `toBookingTalentPreview` | id, name, photo, city |
| Notifications and push | template tokens | names and titles only |
| Shortlist / compare | none (shortlist is `Application.status = SHORTLISTED`) | n/a |
| Exports | none in the API | n/a |
| Admin (`src/modules/admin`) | `admin-users.service.ts` and others | explicit fields, none of the four |

Admins read the full profile through `/v1/public/talents/:id` and `/v1/talents/:id` with the CASTING
audience. They used to get `null` for the four keys and now get no key at all. No admin payload ever
carried the values.

### Booking detail (`BookingView.talentAllergies`)

- Present only on `GET /v1/bookings/:id`, read by that booking's producer, when the booking is
  `ACCEPTED` and is not closed by a block. The value is the talent's current `allergies`, or `null`
  when they listed none.
- Absent on `ISSUED`, `DECLINED`, `CANCELLED` and `COMPLETED`. Also absent on the talent's own read
  (`GET /v1/bookings/me/:id`), on both lists (`GET /v1/bookings`, `GET /v1/bookings/me`), on every
  write response (issue, accept, decline, cancel, complete, attest) and on the thread offer card.
- Another producer still gets `404` on the booking. A talent on the producer route gets `403`, and an
  unauthenticated caller gets `401`.
- The reveal is opt-in. `toBookingView(..., { viewer: "producer", talentAllergies: true })` is passed
  only by `BookingService.getOneForProducer`, and the mapper checks the viewer, the status and the
  block itself (`canRevealTalentAllergies`), so a missing check fails closed.

## Decisions

- **No extra query for `talentAllergies`.** The producer's booking read already loads the booking's
  talent row (`fullInclude`), so the mapper reads `allergies` from that row. This costs no extra
  round trip and no extra select.
- **A booking closed by a block does not reveal allergies.** A talent who blocked the producer has
  withdrawn from them: that producer can no longer open the profile at all. A block cancels every
  ACCEPTED booking whose shoot has not ended, so the bookings that stay ACCEPTED and closed are past
  shoots, where the producer has no safety need. The contract says "present only when", and this
  only narrows it.
- **Admins lose the keys on the CASTING view too.** The contract says "every non-owner audience".
  Admins never received the values (they got `null`), so they lose no information.
- **Mobile:** the app casts responses to TS types without runtime validation, and it reads these keys
  only in the owner's hub form, which is fed by `/v1/talents/me`. Old builds keep working.

## Tests

- `src/modules/talent/talent.mapper.spec.ts`: the four keys are absent (checked with `in` and
  `toHaveProperty`, and absent from the JSON) for CASTING with and without
  `revealWeight`/`revealContact`, for PUBLIC and for the default audience. They are present for the
  OWNER, filled or `null`. The other owner-only keys are unchanged, and every audience parses against
  the shared schema.
- `src/modules/booking/booking.service.spec.ts`: `talentAllergies` is present on ACCEPTED (value and
  `null`). It is absent on the four other statuses, on a closed booking, on the talent's read, on both
  lists, on the thread card (every side) and on the accept response. Another producer gets 404, the
  mapper needs the opt-in, and the view parses with and without the key.
- `test/integration/producer-privacy.spec.ts`: these run against a real database.
  - Profile by id, by slug and `/v1/talents/:id`. The producer, booked producer, admin, anonymous
    caller and another talent get none of the four keys. `/v1/talents/me` and the owner's read on
    the public path have them.
  - None of the four appears on search rows, the applicant list and detail, the thread, or the
    client link (producer JSON and public HTML). The thread check covers both sides, and it has an
    ACCEPTED booking, so the offer card (`booking`) is included and has no `talentAllergies`.
  - Booking detail: the full status matrix, the talent's read, both lists, another producer (404),
    a talent (403) and an unauthenticated caller (401). The closed booking is a past shoot blocked
    through `POST /v1/talents/me/block`, the only ACCEPTED-and-closed state production reaches.
  - End-to-end guard through the real endpoints. It runs issue → accept → complete and
    issue → accept → cancel, then creates an invitation and reads the invite sheet
    (`/v1/invitations/roles`) and the sent list (`/v1/invitations/sent`). It also reads the
    producer's `GET /v1/notifications/me` after the accept and again at the end. None of these
    carries the keys or the value.
- Updated: `talent.service.spec.ts` and `test/integration/qa-projects.spec.ts` asserted `null` for
  these keys and now assert that the keys are absent.
