# Applicant age on the producer's applicant views

Approved by the product owner on 2026-12-21.

## The problem

`ApplicationTalentPreview.ageYears` is the age on an applicant's card in the producer's applicant
list and detail. It was computed from the date of birth for every applicant, so a producer saw the
exact age of a talent who had turned on "hide my age" (`TalentProfile.hideAge`) and of minors.
Every other producer-facing payload already hid it: the talent profile and search row (no `age`,
no `ageBucket`) and the client page.

## The rule

`ageYears` is `null` when the talent hides their age or is a minor:

- `hideAge` is on, or
- `isMinor` is set, or
- the date of birth is under 18 (`TALENT_MIN_AGE_YEARS`), whatever the flag says. This is the test
  the apply guard and the client page's `isUnderage` use; a legacy row or an edited date of birth
  can disagree with the flag.

Everyone else keeps their exact age, as before. The value is read live on every request, so a
talent who turns "hide my age" off shows their age again on the producer's next read.

The code is `applicantAge` in `src/modules/application/application.mapper.ts`. It reuses the
mapper's existing `ageFrom`; no new age formula.

## Where it applies

Every response that embeds the producer's talent card (`toApplicationView(…, "producer")`):

| Endpoint | Screen |
| --- | --- |
| `GET /v1/projects/:projectId/applications` | applicant list, every folder and sort |
| `GET /v1/applications/:id` | applicant detail |
| `POST /v1/applications/:id/shortlist` | the row returned after shortlisting |
| `POST /v1/applications/:id/unshortlist` | the row returned after un-shortlisting |
| `POST /v1/applications/:id/reject` | the row returned after a reject |

The talent's own application views (`POST /v1/roles/:roleId/applications`,
`GET /v1/applications/me`, `POST /v1/applications/:id/withdraw`) carry no talent card at all
(`talent: null`), so nothing changes there.

## What stays

- No schema or shape change. `ageYears` was already `z.number().int().nullable()`, and the key is
  always present.
- `isMinor` stays on the card as stored. A row whose flag is unset but whose date of birth is under
  18 shows `isMinor: false` and `ageYears: null`.
- The apply guard keeps reading the real age: it is a safety check, not a display.
- Admin views keep the date of birth, which admins need for identity checks:
  `GET /v1/admin/users/:id` (`talentProfile.dob`) and `GET /v1/admin/verifications`
  (`profile.dob`).

## Mobile

The mobile app already handles a null `ageYears`: the card shows no age and no "fits the age range"
hint. No app release is needed.

## Why

A talent who hides their age has asked producers not to see it, and the applicant card was the one
place that ignored the switch. A minor's age is never shown to another user. Hiding the age on the
card, rather than the whole card, keeps the applicant reviewable on everything else they shared.

## Tests

- Unit: `src/modules/application/application.mapper.spec.ts` (adult, `hideAge`, `isMinor`, a date of
  birth under 18 with the flag unset, the 18th birthday, the producer and talent embeds).
- Integration: `test/integration/applicant-hidden-age.spec.ts` (list in three queries, detail,
  shortlist answer and folder, turning the switch back off, the talent's own list).
