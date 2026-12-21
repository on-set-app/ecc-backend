# UX phase — B3b: measurements, voice sample, producer fields, archive

Step B3b of the UX phase. It adds three talent measurements, brings the voice sample back as a media kind,
adds the producer's country and portfolio links (and shows the owner their phone), gives the booked talent
the producer's phone on an accepted booking, and lets a producer archive a live project back to drafts. Every new response key is optional in the shared schemas; no
response key is removed or renamed; no new error code is introduced.

## Database (migration `20261221150000_ux_b3b_profile_extras`)

Additive only: no stored value is rewritten, and the new columns take constant defaults (a catalog change,
no table rewrite). It sets `lock_timeout = '5s'` first, so a busy table fails the deploy fast.

| Table | Column | Type | Default |
|---|---|---|---|
| TalentProfile | `inseamCm`, `shouldersCm` | int, nullable | null |
| TalentProfile | `topSize` | enum `ClothingSize`, nullable | null |
| ProducerProfile | `country` | text, not null | `'EG'` |
| ProducerProfile | `portfolioLinks` | text[] | `{}` |
| Project | `archivedAt` | timestamp, nullable | null |

Constraints Prisma does not model (comments in `schema.prisma` point here), each added `NOT VALID` and then
validated:

- `ProducerProfile_country_format`: two upper-case letters (the list itself is checked by the API).
- `MediaAsset_talentId_voice_key`: a partial unique index, at most one live (`deletedAt` null) `AUDIO`
  row with no `dialect` per talent. Rows of the retired per-dialect voice-over always carry a dialect
  and may still be live; the index leaves them out, the migration leaves them as they are, and the API
  never serves one (see Voice sample).

`archivedAt` has no constraint: it is read only while the status is `DRAFT`, and every write that moves
a project out of `DRAFT` (submit, close, account closure) clears it.

If the deploy stops on the lock timeout, Postgres rolls the whole file back (nothing is applied), but
Prisma records the migration as failed and refuses later deploys until it is marked rolled back:
`prisma migrate resolve --rolled-back 20261221150000_ux_b3b_profile_extras`, then deploy again.

## Talent measurements

`POST /v1/talents/me` and `PATCH /v1/talents/me` take, all optional:

| Key | Rule |
|---|---|
| `inseamCm` | integer 30–130 (`INSEAM_CM_MIN`, `INSEAM_CM_MAX`) |
| `shouldersCm` | integer 20–80 (`SHOULDERS_CM_MIN`, `SHOULDERS_CM_MAX`) |
| `topSize` | `ClothingSizeValues` (`XS` … `XXL`) |

Absent leaves the stored value, `null` erases it. Anything else is `400 VALIDATION_FAILED` with the key as
the issue path.

`TalentPublicView` carries `inseamCm` and `shouldersCm` with the chest / waist / hips rule: the owner,
admins and verified producers get the stored value; unverified producers, other talents and anonymous
readers get `null`. `topSize` follows `clothingSize`: every audience that reads the profile gets the stored
value. None of the three is a role criterion or a search filter, and they do not change readiness or
completeness.

## Voice sample (`MediaKind` `AUDIO`)

`MediaKindValues` is `IMAGE`, `VIDEO`, `AUDIO`. A talent has at most one live voice sample: a live
`AUDIO` row with no `dialect`. A live row of the retired per-dialect voice-over (it has a dialect) is
never served as the voice sample, never listed in the gallery, and is replaced by the next register.

- `POST /v1/media/upload-url` with `kind: "AUDIO"`: `contentType` one of `MEDIA_ALLOWED_AUDIO_TYPES`
  (`audio/mp4`, `audio/x-m4a`, `audio/mpeg`, `audio/aac`), else `415 MEDIA_CONTENT_TYPE_UNSUPPORTED`;
  `sizeBytes` up to `MEDIA_MAX_AUDIO_BYTES` (10 MB), else `413 MEDIA_TOO_LARGE`. The key is
  `talent/{talentId}/audio/{ulid}.{m4a|mp3|aac}`. The gallery cap does not apply.
- `POST /v1/media` with `kind: "AUDIO"` (201 `MediaAssetView`): `durationMs` up to 60 000. `isPrimary: true`,
  `thumbKey`, `shotType`, `capturedAt` or `isIntro` are `400 VALIDATION_FAILED`. Key, object and content
  type checks are the same as for other kinds. The new sample replaces the live one (soft delete, in the
  same transaction under the talent lock); after commit the replaced object is deleted from storage,
  best-effort as on `DELETE`. Never refused for the gallery cap.
- `DELETE /v1/media/:id`: as for any asset (owner only, `403 MEDIA_NOT_OWNED` otherwise).
- Gallery endpoints refuse it: `POST /v1/media/:id/primary` `422 MEDIA_PRIMARY_INVALID_KIND`,
  `POST /v1/media/:id/showreel` `422 MEDIA_SHOWREEL_INVALID_KIND`, `POST /v1/media/:id/intro`
  `400 MEDIA_INTRO_INVALID_KIND`, `PATCH /v1/media/:id` `400 MEDIA_SHOT_TYPE_INVALID_KIND`,
  `PATCH /v1/media/order` `409 MEDIA_ORDER_INVALID`. `GET /v1/media` never lists it.
- `TalentPublicView.voiceSample` (`MediaAssetView` or `null`) goes to every audience that gets `media`,
  so it is withheld with the profile (blocked producer, hidden or moderated profile); `media` never
  contains an `AUDIO` asset.
- Applying with the voice sample's id in `selectedMediaIds` is `403 APPLICATION_NOT_ALLOWED`; applicant
  media lists never contain `AUDIO`.
- `GET /v1/admin/users/:id` `media` lists every live asset, the voice sample included.

`POST /v1/media` key rules, every kind: `key` is one flat name under the talent's segment for its kind
(`talent/{talentId}/{image|video|audio}/{name}`), else `409 MEDIA_UPLOAD_MISMATCH`; the same holds for
`thumbKey` under `talent/{talentId}/thumb/`. A `thumbKey` whose object was never uploaded is left out
(`thumbUrl` null) rather than refused.

## Producer fields

`POST /v1/producers/me`, `PATCH /v1/producers/me`:

| Key | Rule |
|---|---|
| `website` | trimmed, at most 300 characters, an https URL with a host; `http://` is stored as `https://`; `null` clears (update only). On `PATCH`, a value equal to the stored one is kept as it is, even if it predates this rule |
| `portfolioLinks` | up to 5 links (`PRODUCER_PORTFOLIO_LINKS_MAX`), each with the website rule; repeats dropped; replaces the stored list; `null` stores `[]` (update only) |
| `country` | ISO 3166-1 alpha-2 from `COUNTRY_CODES`, any case in, upper case stored; not nullable; `EG` when never sent |
| `governorate`, `city` | by the country: the one sent, else the stored one (`EG` on create). In `EG`, `governorate` is an `EgyptGovernorates` key and `city` keeps its rule. Anywhere else both are free text: control, bidi and invisible characters stripped, trimmed, 1–80 characters (`PRODUCER_PLACE_MAX_LENGTH`), contact details redacted as in `about`; a value equal to the stored one is kept as it is |

A bad value is `400 VALIDATION_FAILED` (path `website`, `country`, `governorate`, `city`, `portfolioLinks`
or `portfolioLinks.<index>`). The phone is not taken here: it is written by `PUT /v1/me/phone`.

A move to `EG` (`country: "EG"` on a profile stored with another country) needs an `EgyptGovernorates`
governorate, sent with it or already stored; otherwise it is `400` at `governorate`. A move away from `EG`
keeps the stored governorate and city.

Links that give out a phone number are refused (`400` at `portfolioLinks.<index>`, or at `website` for a
website that changes): WhatsApp (`wa.me`, `whatsapp.com` and their subdomains), Viber (`viber.com`,
`viber.click` and their subdomains), Telegram number links (`t.me/+<digits>`), and any link holding a phone
number as the chat contact filter reads one. In a link, a number counts only as a whole run of digits, and
not in the bare ten-digit local form (`1XXXXXXXXX`, no `0` and no country code), which is also the shape of
a video id. A stored website sent back unchanged is not checked again.

Older app builds send the stored `website` back with every profile save. A website stored before the https
rule (any URL was taken then) is therefore accepted unchanged on `PATCH`, and not upgraded; only a changed
value is held to the rule. On every read, a stored website that is not an `http` or `https` URL is given
as `null` (it stays stored). The same builds know no `country`: they send the stored `governorate` and
`city` back, which are kept as they are.

Existing fields cover the rest of the producer profile: `contactName` and `jobTitle` (organisations),
`about`, `socialLinks`, and `logoUrl` (the one producer picture, set through
`POST /v1/producers/me/logo-url` and `logoKey`).

What each audience reads:

| Key | Owner (`GET /v1/producers/me`) | Talents, other producers, public (`GET /v1/producers/:id`, `GET /v1/public/producers/:id`) | Admins (`GET /v1/admin/users/:id`) |
|---|---|---|---|
| `phone` | yes (read-only) | never | on the user summary (unchanged) |
| `contactName`, `jobTitle` | yes | never | yes |
| `country`, `portfolioLinks` | yes | yes | yes, on the producer block |
| `governorate` (and `city` where the view has it) | as stored | as stored | as stored |

`GET /v1/producers/:id` answers `404 NOT_FOUND` for a soft-deleted producer, as for a hidden one.

`projectsCount` (`GET /v1/producers/:id`, `GET /v1/public/producers/:id`) and `projectsPublished`
(`GET /v1/producers/me/stats`) count the producer's projects that were ever published (`firstPublishedAt`
set) and are not deleted, so archiving, a live edit in review or a rejected live edit does not lower them.

## The producer's phone on the talent's booking

`BookingView.producerPhone` (string or null, optional key): the account phone of the project's owner.

| Read | Value |
|---|---|
| The booked talent: `GET /v1/bookings/me/:id`, the rows of `GET /v1/bookings/me` | the phone while the booking is `ACCEPTED` and the talent has not blocked the producer; `null` otherwise (and when the account has no phone) |
| Everything else: the producer's `GET /v1/bookings/:id` and `GET /v1/bookings`, write responses, the thread offer card | key absent |

It is the talent's side of `talentAllergies` (same status, same block). Another talent's read of the
booking stays `404`. No other payload carries the producer's phone.

## Archive and finish a project

### `POST /v1/projects/:id/archive` (producer, project owner) → 200 `ProjectView`

| From | Result |
|---|---|
| `PUBLISHED`, no `ISSUED` or `ACCEPTED` booking | `DRAFT`, `rolesFrozen: false`, `archivedAt` set |
| `PUBLISHED` with an `ISSUED` or `ACCEPTED` booking | `409 PROJECT_HAS_LIVE_BOOKINGS`, params `{ liveBookingCount, blockers[] }` as for close |
| `DRAFT` with `archivedAt` set | 200, unchanged |
| any other state | `409 PROJECT_INVALID_TRANSITION` |

No token `401`; a talent or an admin `403`; another producer's or a missing project `404`.

An archived project is off every talent surface (they read `PUBLISHED` only): apply is `409 ROLE_NOT_OPEN`,
invite is `403 INVITATION_NOT_ALLOWED`, shortlisting and new offers wait. Roles keep their open or closed
state and are editable again; they cannot be deleted, nor can the project (it was published).
Applications, invitations and threads keep their state. `POST /v1/projects/:id/submit` sends it back to
review and clears `archivedAt`; approval publishes it again. Archiving sends no notification; moving the
shoot dates of an archived draft notifies its applicants as on a live project.

`ProjectView.archivedAt` (string or null, optional key) is non-null only on an archived draft.

### `POST /v1/projects/:id/close` (finish) — changes

- A project that was ever published (`firstPublishedAt` set) and is now `DRAFT` (archived, or a rejected
  live edit edited back) or `REJECTED` closes like a published project (open roles closed, refused over a
  live booking), and `archivedAt` is cleared. A `DRAFT` or `REJECTED` project never published is still
  `409 PROJECT_INVALID_TRANSITION`.
- A `CLOSED` project answers 200 unchanged (it was `409 PROJECT_INVALID_TRANSITION`).
- The final write is guarded: a close that lost a race to a live edit or a submit answers `409`, and one
  that lost to another close answers 200.

### Concurrency

- Archive is one transaction: the live-booking count, then a write guarded on `PUBLISHED`. A second
  archive answers 200; an archive that lost to a live edit or a close answers `409`.
- Close keeps the role-then-project write order every role edit uses, so the two cannot deadlock.
- Submit is guarded on `DRAFT`, so it never brings back a project a concurrent close finished.
- An apply, invite or offer that read the project as live just before it was archived can still land, as
  with close; it then waits on the archived project like any other.

### Permission

`ProjectService.expectLifecycleAccess` decides who may archive or finish: the project's owner today, and
the one place to widen when project team members get these rights.
