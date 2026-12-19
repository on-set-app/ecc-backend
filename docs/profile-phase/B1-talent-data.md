# Talent profile phase — B1: new talent data

Step B1 of the talent profile phase. It adds the new talent data (playing age, training, recent brands,
"not open to", chest / waist / hips, availability), the intro video, the counted photo slots, and photo
relabelling. The contract is the "Shared vocabulary" and "B1" sections of the phase contract; this page
records what was built and the choices made where the contract left room.

Out of scope here (other steps): readiness / `tabReady` / `sectionsSavedAt` / `saved` (B4, B5), producer
privacy (B2), playing-age matching (B3). Matching and the four private keys (`bloodType`,
`maritalStatus`, `educationLevel`, `allergies`) are unchanged.

## Shared vocabulary

- `src/shared/enums/index.ts`: `ProfileTabValues`, `AvailabilityStatusValues`, `BrandCategoryValues`;
  `ShotTypeValues` gains `NATURAL` (appended).
- `src/shared/taxonomy/profile.ts` (new): `CATEGORY_TAB`, `talentTabs(categories)`,
  `BRAND_CATEGORY_LABELS`, `NOT_OPEN_TO_CHIPS` (canonical Arabic values) with
  `NOT_OPEN_TO_CHIP_LABELS_EN`, and `READINESS_ITEMS` (keys only; B4 uses them).
- `talentTabs` takes plain strings, so a legacy or unknown category simply has no tab.

## Database (migration `20261219150000_profile_talent_data`)

Additive only.

| Table | Column | Type | Default |
|---|---|---|---|
| TalentProfile | `playingAgeMin`, `playingAgeMax` | int, nullable | null |
| TalentProfile | `training`, `recentBrands` | jsonb | `[]` |
| TalentProfile | `notOpenTo` | text[] | `{}` |
| TalentProfile | `chestCm`, `waistCm`, `hipsCm` | int, nullable | null |
| TalentProfile | `availabilityStatus` | enum `AvailabilityStatus` (OPEN, BUSY, NOT_LOOKING) | OPEN |
| TalentProfile | `busyUntil` | date, nullable | null |
| MediaAsset | `isIntro` | boolean | false |

The enum `ShotType` gains `NATURAL`.

Constraints Prisma does not model (listed in comments in `schema.prisma`), each added `NOT VALID` and then
validated:

- `TalentProfile_playing_age_pair`: both playing ages or neither, and min ≤ max.
- `TalentProfile_busy_until_with_busy`: `busyUntil` is set exactly when the status is BUSY.
- `MediaAsset_intro_video_only`: only a VIDEO can be the intro.
- `MediaAsset_intro_not_showreel`: a video is never both the intro and the showreel.
- Partial unique index `MediaAsset_talentId_intro_key` on `(talentId) WHERE isIntro AND deletedAt IS NULL`:
  at most one live intro per talent (the same pattern as the showreel).

`prisma migrate diff` against the schema shows no drift, because CHECKs and partial indexes are not part of
the Prisma model.

## Profile write: POST / PATCH /v1/talents/me

All new keys are optional. Absent leaves the value as it is. `null` erases a number. `[]` clears a list.

| Key | Rule |
|---|---|
| `playingAgeMin`, `playingAgeMax` | int 13–99, min ≤ max. Both in one write (two numbers or two nulls). One alone, or a number with a null, is 400. |
| `training` | up to 10 `{title, place?, year?}`; title and place 1–80 (trimmed); year 1950–2100. Replaces the list. |
| `recentBrands` | up to 10 `{category, month, brand?, showBrand?}`; `month` is `YYYY-MM`, from 12 months before the current month up to the current month; brand 1–60; `showBrand` defaults to false. Replaces the list. |
| `notOpenTo` | values from `NOT_OPEN_TO_CHIPS`, deduped. |
| `chestCm`, `waistCm`, `hipsCm` | int 40–200, or null. |
| `availabilityStatus` | OPEN, BUSY or NOT_LOOKING. Not nullable. |
| `busyUntil` | `YYYY-MM-DD`. Required with BUSY (today up to 365 days ahead). With OPEN or NOT_LOOKING only `null` is accepted, and writing those statuses always clears it. Any `busyUntil` without `availabilityStatus` is 400. |

Errors are `400 VALIDATION_FAILED` with `params.issues[].path` naming the field (`playingAgeMin`,
`busyUntil`, `recentBrands.0.month`, ...).

The rules hold on PATCH as well as POST. Both schemas are built from one unrefined object,
`TalentProfileFields`: `CreateTalentProfileInput = TalentProfileFields.superRefine(...)` and
`UpdateTalentProfileInput = TalentProfileFields.partial().extend(...).superRefine(...)`. In zod v3 a refined
schema has no `.partial()` / `.extend()` / `.shape`, so a consumer that needs the shape must use
`TalentProfileFields`.

### Dates and the platform day

"Today" and "this month" are the Cairo calendar day (`toPlatformDay`). Shared code cannot import the
backend-only platform-day helper, so the rule runs in two places:

- The DTO checks leniently: it accepts a day or month that is valid for the UTC day of now or of now + 3 h
  (Cairo is UTC+2 or UTC+3). The DTO refinement takes an optional `now` for tests.
- The service re-checks exactly against the Cairo day (`assertProfileDates` in
  `src/modules/talent/helpers/profile-data.ts`) before writing, with the same error shape.

### Storage

`profileDataColumns` maps the input to explicit columns. Training and brand text go through the existing
contact-detail redaction, like the other free-text profile fields. Brands are stored as
`{category, month, brand | null, showBrand}`. Writing any `availabilityStatus` also writes `busyUntil`
(the day for BUSY, otherwise null).

## Profile read: TalentPublicView

All new keys are `.optional()` in the shared schema.

| Key | Owner | Others (producer, admin, public, another talent) |
|---|---|---|
| `playingAgeMin`, `playingAgeMax`, `training`, `notOpenTo` | yes | yes (added to `SHARED_KEYS`) |
| `recentBrands` | every stored entry, with `showBrand` | entries from the last 12 months (Cairo month), as `{category, month, brand}`; `brand` is null unless `showBrand` |
| `chestCm`, `waistCm`, `hipsCm` | yes | the same rule as `weightKg`: verified producers and admins see them; null for everyone else |
| `availabilityStatus`, `busyUntil` | effective value | effective value |

The effective availability: BUSY whose `busyUntil` is today or later reads BUSY with the day. BUSY whose day
has passed (or that has no day) reads OPEN with `busyUntil: null`. OPEN and NOT_LOOKING read as stored, with
`busyUntil: null`.

Stored JSON that does not parse (`training`, `recentBrands`) reads as `[]` instead of failing the request.

The 12-month window is the same for the write rule and the read filter, so an entry ages out of other
people's view at the same point it stops being writable.

## Media

### Intro video

- `MediaAssetView.isIntro` (optional on read).
- `POST /v1/media/:id/intro` → 200 with the asset. Clears any other intro. If this video was the showreel,
  its showreel flag is cleared and no other video is promoted. A photo is `400 MEDIA_INTRO_INVALID_KIND`.
- `DELETE /v1/media/:id/intro` → 200 with the asset. Idempotent; it works on any owned asset.
- `POST /v1/media/:id/showreel` on the intro clears its intro flag.
- `POST /v1/media` accepts `isIntro: true` for a VIDEO (any other kind is `400 VALIDATION_FAILED`).
  A video registered as the intro is never auto-designated as the showreel. Deleting the showreel never
  promotes the intro.

### Counted slots

- `SHOT_TYPE_LIMITS = {DIGITALS: 4, NATURAL: 6}` in `src/shared/dto/media.ts`, plus `shotTypeLimit()`.
- HEADSHOT, FULL_BODY, PROFILE and THREE_QUARTER stay one per slot (a new upload replaces the old one).
  DIGITALS no longer replaces; it counts.
- A register into a full counted slot is `409 MEDIA_SLOT_FULL` with `params: {shotType, max}`. The presign
  (`POST /v1/media/upload-url` with a `shotType`) refuses a full slot the same way, so the app learns before
  it uploads.

### PATCH /v1/media/:id

`{shotType?: ShotType | null, capturedAt?: ISO datetime | null}` → 200 with the asset. IMAGE only
(VIDEO is `400 MEDIA_SHOT_TYPE_INVALID_KIND`); owner only. Absent keys stay as they are; `null` clears.
It never deletes or supersedes: moving into a full slot is `409 MEDIA_SLOT_FULL`, and that includes an
occupied one-per-slot type (`max: 1`). Relabelling a photo to the slot it is already in is always allowed.
A future `capturedAt` is `400 MEDIA_CAPTURED_AT_INVALID`, as on register.

### Concurrency

Every media write that sets a flag or counts a slot (register, intro, showreel, relabel, showreel
promotion) runs in a transaction that first locks the talent row (`SELECT ... FOR NO KEY UPDATE`, the same
pattern as talent blocks). Racing requests for one talent run one after another, so the slot count cannot
be exceeded and only one intro survives. The partial unique index is the backstop: a unique violation is
retried once and never reaches the client as a raw 409 / 500.

### Completeness

Register, delete, set intro (it can take the showreel flag off) and a relabel that changes `shotType`
recompute profile completeness. Clearing the intro and a capture-date-only relabel do not change any
completeness input.

### Auth

The media controller is TALENT only: no token is 401, a producer is 403. Another talent's asset is
`403 MEDIA_NOT_OWNED`. A missing or deleted asset is 404.

## New error codes

| Code | Status | When |
|---|---|---|
| `MEDIA_INTRO_INVALID_KIND` | 400 | `POST /v1/media/:id/intro` on a non-VIDEO |
| `MEDIA_SHOT_TYPE_INVALID_KIND` | 400 | `PATCH /v1/media/:id` on a non-IMAGE |
| `MEDIA_SLOT_FULL` | 409 | a counted or occupied slot is full; `params: {shotType, max}` |

## Tests

- Unit: `src/shared/taxonomy/profile.spec.ts`, `src/shared/dto/talent.profile-data.spec.ts`,
  `src/shared/dto/media.profile-data.spec.ts`, `src/modules/talent/talent.mapper.profile-data.spec.ts`,
  `src/modules/talent/helpers/profile-data.spec.ts`, `src/modules/talent/talent.service.profile-data.spec.ts`,
  `src/modules/media/media.service.profile-data.spec.ts`, plus additions to `media.repository.spec.ts`.
- Integration: `test/integration/profile-talent-data-migration.spec.ts` (defaults, CHECKs, index),
  `test/integration/profile-talent-data.spec.ts` (write round-trips, 400s, audience filtering),
  `test/integration/profile-media.spec.ts` (intro, slots, relabel, races, auth).
