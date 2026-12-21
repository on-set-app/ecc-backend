# UX phase — B3b: measurements, voice sample, producer fields, archive

Step B3b of the UX phase. It adds three talent measurements, brings the voice sample back as a media kind,
adds the producer's country and portfolio links (and shows the owner their phone), and lets a producer
archive a live project back to drafts. Every new response key is optional in the shared schemas; no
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
- `Project_archived_is_draft`: `archivedAt` is null unless the status is `DRAFT`.
- `MediaAsset_talentId_voice_key`: a partial unique index, at most one live (`deletedAt` null) `AUDIO`
  row per talent. No live `AUDIO` row is expected (an earlier migration soft-deleted every one, and no
  write path took `AUDIO` since); the migration does not clean any up, so two live rows of one talent
  would stop the deploy at the index build.

## Talent measurements

`POST /v1/talents/me` and `PATCH /v1/talents/me` take, all optional:

| Key | Rule |
|---|---|
| `inseamCm` | integer 30–130 (`INSEAM_CM_MIN`, `INSEAM_CM_MAX`) |
| `shouldersCm` | integer 20–80 (`SHOULDERS_CM_MIN`, `SHOULDERS_CM_MAX`) |
| `topSize` | `ClothingSizeValues` (`XS` … `XXL`) |

Absent leaves the stored value, `null` erases it. Anything else is `400 VALIDATION_FAILED` with the key as
the issue path.

`TalentPublicView` carries the three keys with the chest / waist / hips rule: the owner, admins and
verified producers get the stored value; unverified producers, other talents and anonymous readers get
`null`. They are not role criteria or search filters, and they do not change readiness or completeness.

## Voice sample (`MediaKind` `AUDIO`)

`MediaKindValues` is `IMAGE`, `VIDEO`, `AUDIO`. A talent has at most one live voice sample.

- `POST /v1/media/upload-url` with `kind: "AUDIO"`: `contentType` one of `MEDIA_ALLOWED_AUDIO_TYPES`
  (`audio/mp4`, `audio/x-m4a`, `audio/mpeg`, `audio/aac`), else `415 MEDIA_CONTENT_TYPE_UNSUPPORTED`;
  `sizeBytes` up to `MEDIA_MAX_AUDIO_BYTES` (10 MB), else `413 MEDIA_TOO_LARGE`. The key is
  `talent/{talentId}/audio/{ulid}.{m4a|mp3|aac}`. The gallery cap does not apply.
- `POST /v1/media` with `kind: "AUDIO"` (201 `MediaAssetView`): `durationMs` up to 60 000. `isPrimary: true`,
  `thumbKey`, `shotType`, `capturedAt` or `isIntro` are `400 VALIDATION_FAILED`. Key, object and content
  type checks are the same as for other kinds. The new sample replaces the live one (soft delete, in the
  same transaction under the talent lock). Never refused for the gallery cap.
- `DELETE /v1/media/:id`: as for any asset (owner only, `403 MEDIA_NOT_OWNED` otherwise).
- Gallery endpoints refuse it: `POST /v1/media/:id/primary` `422 MEDIA_PRIMARY_INVALID_KIND`,
  `POST /v1/media/:id/showreel` `422 MEDIA_SHOWREEL_INVALID_KIND`, `POST /v1/media/:id/intro`
  `400 MEDIA_INTRO_INVALID_KIND`, `PATCH /v1/media/:id` `400 MEDIA_SHOT_TYPE_INVALID_KIND`,
  `PATCH /v1/media/order` `409 MEDIA_ORDER_INVALID`. `GET /v1/media` never lists it.
- `TalentPublicView.voiceSample` (`MediaAssetView` or `null`) goes to every audience that gets `media`;
  `media` never contains an `AUDIO` asset.
- Applying with the voice sample's id in `selectedMediaIds` is `403 APPLICATION_NOT_ALLOWED`; applicant
  media lists never contain `AUDIO`.
- `GET /v1/admin/users/:id` `media` lists every live asset, the voice sample included.

## Producer fields

`POST /v1/producers/me`, `PATCH /v1/producers/me`:

| Key | Rule |
|---|---|
| `website` | trimmed, at most 300 characters, an https URL with a host; `http://` is stored as `https://`; `null` clears (update only). On `PATCH`, a value equal to the stored one is kept as it is, even if it predates this rule |
| `portfolioLinks` | up to 5 links (`PRODUCER_PORTFOLIO_LINKS_MAX`), each with the website rule; repeats dropped; replaces the stored list; `null` stores `[]` (update only) |
| `country` | ISO 3166-1 alpha-2 from `COUNTRY_CODES`, any case in, upper case stored; not nullable; `EG` when never sent |

A bad value is `400 VALIDATION_FAILED` (path `website`, `country`, `portfolioLinks` or
`portfolioLinks.<index>`). `governorate` and `city` keep their rules. The phone is not taken here: it is
written by `PUT /v1/me/phone`.

Older app builds send the stored `website` back with every profile save. A website stored before the https
rule (any URL was taken then) is therefore accepted unchanged on `PATCH`, and not upgraded; only a changed
value is held to the rule.

Existing fields cover the rest of the producer profile: `contactName` and `jobTitle` (organisations),
`about`, `socialLinks`, and `logoUrl` (the one producer picture, set through
`POST /v1/producers/me/logo-url` and `logoKey`).

What each audience reads:

| Key | Owner (`GET /v1/producers/me`) | Talents, other producers, public (`GET /v1/producers/:id`, `GET /v1/public/producers/:id`) | Admins (`GET /v1/admin/users/:id`) |
|---|---|---|---|
| `phone` | yes (read-only) | never | on the user summary (unchanged) |
| `contactName`, `jobTitle` | yes | never | yes |
| `country`, `portfolioLinks` | yes | yes | yes, on the producer block |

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
review and clears `archivedAt`; approval publishes it again. No notification is sent.

`ProjectView.archivedAt` (string or null, optional key) is non-null only on an archived draft.

### `POST /v1/projects/:id/close` (finish) — changes

- An archived draft closes like a published project (open roles closed, refused over a live booking),
  and `archivedAt` is cleared.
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
