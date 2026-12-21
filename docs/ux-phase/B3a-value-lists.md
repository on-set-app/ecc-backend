# UX phase B3a: value lists, role criteria, search filters

Step B3a of the UX phase. It adds the new values for gender, availability, travel and profile
visibility, adds look and level lists (eyes, hair, build, wardrobe size, and six level lists on the
skill level scales), lets a role ask for the new criteria, and lets a producer search by them. Out of
scope here (other steps): new measurements, the voice sample, producer profile fields, finishing or
archiving a project.

Shipped app builds must keep working until a build that knows the new values is the minimum version.
So this step stores every value as sent, old or new, and rewrites nothing. Moving stored old values to
the new lists is a separate migration that ships later (see "Old → new mapping").

## Rules used for every list

- New values are added to the existing Postgres enums with `ALTER TYPE ... ADD VALUE`. No enum value
  is dropped or rewritten: shipped builds still send and read the old ones.
- Writes accept both lists and store the value as sent. `src/shared/enums` keeps the new list in
  `*Values`, the old values in `Legacy*Values`, and every accepted value in `*InputValues`
  (`StoredGenderValues` for gender).
- Every rule reads an old value as its new value: listing and opening profiles, client links,
  invitations, role-match alerts, search and feed filters, match scoring. The shared helpers are
  `genderOf`, `genderIdentityOf`, `talentGendersFound`, `roleGenderTakes`, `roleGendersFound`,
  `coerceProfileVisibility`, `coerceTravelReadiness` (`src/shared/enums`) and
  `effectiveAvailability` (`talent.mapper.ts`).
- A response key a shipped build reads carries only values that build knows, or a value it shows
  without blocking a save. Where a shipped build would refuse a save over a value it does not know
  (gender), the new value goes out under a new optional key.
- Mapping rules: never widen who can see a person, never invent a fact about a person, otherwise the
  closest meaning. "Exact" below means the meaning is the same; "closest" means it is not quite.

## Old → new mapping

This table is how every rule reads an old value. Migration `20261221122000_ux_b3a_value_lists_mapping`
applies it to the stored rows (see "The value mapping migration"); it ships only once a build that
knows the new values is the minimum version, and until then stored values stay as sent.

| List | Old value (stored, or sent by an old build) | New value | Exact? | Why |
|---|---|---|---|---|
| Gender (talent) | `MALE`, `FEMALE` | same | exact | |
| | `OTHER` | `PREFER_NOT_TO_SAY` | closest | `OTHER` never said which identity; `NON_BINARY` would invent one. |
| | — | `NON_BINARY` (new) | | |
| Gender (role) | `MALE`, `FEMALE` | same | exact | Role writes still take only `MALE` / `FEMALE` (or null = any). |
| | `OTHER` (old rows only) | `NON_BINARY` | closest | A role written for "other" asks for someone who is neither male nor female. |
| Gender filter, talent search (`GET /v1/talents`) | `OTHER` | everyone the `gender` key shows as `OTHER` (`OTHER`, `NON_BINARY`, `PREFER_NOT_TO_SAY`); `PREFER_NOT_TO_SAY` also finds a stored `OTHER` | exact | An old build's filter finds the people it shows as `OTHER`, before and after the stored rewrite. Not stored, so nothing to rewrite. |
| Gender filter, role feed (`GET /v1/discover/roles`) and stored saved searches | `OTHER` | `NON_BINARY` | closest | It matches `Role.gender`, so it maps like the roles it finds; until the rewrite both find a role stored `OTHER` or `NON_BINARY`. |
| Availability | `OPEN` | `OPEN` | exact | |
| | `BUSY` with `busyUntil` = D, D today or later (Cairo) | `NOT_AVAILABLE`, `availableFrom` = D + 1 | exact | Busy through D is available from the next day. |
| | `BUSY` with `busyUntil` before today | `OPEN`, no date | exact | It already read `OPEN` (the B1 effective value). |
| | `NOT_LOOKING` | `NOT_AVAILABLE`, no date | closest | Not looking is a choice, not available a state; no date is invented. |
| | — | `LIMITED` (new) | | |
| Travel | `OWN_GOVERNORATE`, `ALL_EGYPT` | same | exact | |
| | `INTERNATIONAL` | `ALL_EGYPT` | closest | Abroad is not on the new list. Anyone ready to travel abroad travels within Egypt; the abroad part is not kept. |
| | — | `SELECTED_GOVERNORATES` + `travelGovernorates` (new) | | |
| Visibility | `PUBLIC`, `HIDDEN` | same | exact | One rule change: a HIDDEN talent may now apply to roles (below). |
| | `APPLICATIONS_ONLY` | `HIDDEN` | closest | The only value that does not widen. The profile rule is the same (it opens only to a producer the talent applied to or is booked with). Narrower in one place: client links leave out HIDDEN applicants, and they showed APPLICATIONS_ONLY ones. |
| | — | `VERIFIED_PRODUCERS` (new) | | |
| Eye colour | `BROWN`, `HAZEL`, `GREEN`, `BLUE`, `GREY` | same | exact | |
| | — | `BLACK` (new) | | |
| Hair colour | `BLACK`, `BROWN`, `BLONDE`, `RED`, `GREY` | same | exact | |
| | — | `DARK_BROWN`, `BALD` (new) | | |
| Wardrobe size | `ClothingSize` `XS` … `XXL` | same | exact | No change. |
| Build | — | `BodyBuild` `SLIM`, `AVERAGE`, `ATHLETIC`, `BROAD` (new column) | | Null for everyone until they set it. |

### Level lists on the skill level scales

A level belongs to a skill pick in `skillsDetailed`, so the level lists are the skill level scales.
A stored level value never changes (taxonomy rule), so no migration rewrites a level. A value that
left its ladder stays valid on its scale as a **legacy level**: accepted on input and kept as sent,
read back as stored, and ranked as the rung named below by filters, role criteria and match scoring
(`LEGACY_SKILL_LEVELS` in `src/shared/taxonomy/skills.ts`).

`GET /v1/taxonomy/skills` keeps every legacy level inside `levelScales[].levels`, right after the rung
it ranks as (the lowest entry is always a current rung). Shipped builds replace a pick's level that is
missing from `levels` with the lowest one and send every pick on each profile save, so leaving a
legacy level out would silently lower it. The optional `levelScales[].legacyLevels` (`value`,
`label`, `rankAs`) names them, so a newer picker can offer only the current rungs.

| API field | Scale | Rungs, lowest first (stored value, English label) | Old value → rung | Exact? |
|---|---|---|---|---|
| `languageLevel` | `LANG` | `مبتدئ` Basic, `متوسط` Conversational, `بطلاقة` Fluent, `لغة أم` Native (new) | Beginner → Basic, Intermediate → Conversational, Fluent → Fluent (same stored values, English relabelled) | closest, closest, exact |
| `experienceLevel` | `PRO` | `خبرة بسيطة` Beginner (new), `خبرة متوسطة` Intermediate (new), `متقدم` Advanced | `هوبي` Hobby ranks Beginner (legacy); `متقدم` stays Advanced; `احترافي` Professional ranks Advanced (legacy, top rung) | closest, exact, closest |
| `professionalLevel` | `BACKGROUND` | `على دراية` Familiarity, `اشتغلت فيه` Work experience, `مؤهل` Qualified | each to the same rung (English relabelled) | exact |
| `licenceLevel` | `LICENCE` | `من غير رخصة` None (new), `رخصة منتهية` Expired (new), `معايا رخصة` Valid | `بتعلم` Learner ranks None (legacy: a learner holds no licence yet); `معايا رخصة` stays Valid; `محترف` Professional ranks Valid (legacy) | exact, exact, closest |
| `stuntLevel` | `STUNT` (new scale) | `من غير تأهيل` None, `تحت التدريب` Training, `معتمد` Qualified | no old values | |
| `accentLevel` | `ACCENT` (new scale) | `بتمرن` In training, `جاهز للأداء` Performance-ready | no old values (accent skills had no level) | |

- `STUNT` and `ACCENT` are scale values only: an admin puts a section on them in the taxonomy admin.
  Until then a filter or criterion on them matches no one. Both are kept when an old build omits them
  (`SKILL_LEVEL_SCALES_KEPT_WHEN_OMITTED`), and a taxonomy import that uses them must wait for
  migration `20261221120000_ux_b3a_value_lists` (`SKILL_LEVEL_SCALE_MIGRATIONS`).
- Every stored level value is unique across scales, legacy levels included.
- "At least" everywhere: a filter or criterion on rung R matches a pick on that scale ranked R or
  higher.

## Database

Two migrations, each its own transaction (Postgres cannot use a new enum value in the transaction
that adds it). Each sets `lock_timeout = '5s'`, so a busy table fails the deploy fast instead of
queueing queries behind it.

1. `20261221120000_ux_b3a_value_lists`: the new enum values (`Gender`, `ProfileVisibility`,
   `AvailabilityStatus`, `TravelReadiness`, `EyeColor`, `HairColor`, `SkillLevelScale`). Idempotent.
2. `20261221121000_ux_b3a_value_lists_columns`: type `BodyBuild`; columns and CHECKs; one bump of the
   skill taxonomy revision (the level scales changed).

No stored value is rewritten by these two, so a row written from an old build's request holds only
values the previous API revision knows. The third migration, the value mapping, is described below.

| Table | Column | Type | Default |
|---|---|---|---|
| TalentProfile | `availableFrom` | date, nullable | null |
| TalentProfile | `travelGovernorates` | text[]; never null in the API (Prisma `String[]`); the column allows NULL, which the CHECK reads as empty | `{}` |
| TalentProfile | `build` | `BodyBuild`, nullable | null |
| Role | `eyeColor`, `hairColor`, `build`, `clothingSize` | enum, nullable | null (any) |
| Role | `languageLevel`, `experienceLevel`, `professionalLevel`, `licenceLevel`, `stuntLevel`, `accentLevel` | text, nullable (a current rung of the scale) | null (any) |

CHECKs (not in the Prisma model, so `prisma migrate diff` shows no drift), each added `NOT VALID` and
validated in the same migration (the repo's pattern; it saves no lock time here, since the new columns
already hold the table lock). Both hold for rows with old values:

- `TalentProfile_available_from_with_status`: `availableFrom` only with `LIMITED` or `NOT_AVAILABLE`.
- `TalentProfile_travel_governorates_with_selected`: `travelGovernorates` is non-empty exactly when
  `travelReadiness` is `SELECTED_GOVERNORATES`.

`busyUntil` stays: an old build's `BUSY` still stores it, and the B1 CHECK on it still holds.

## Endpoints

Errors: 400 `VALIDATION_FAILED` with `details.field`, 401 `UNAUTHORIZED`, 403 `FORBIDDEN` for the
wrong role, other codes unchanged. No new error codes.

### `POST /v1/talents/me`, `PATCH /v1/talents/me` (TALENT)

New or changed fields; on PATCH absent leaves the value, null erases it:

| Field | Rule |
|---|---|
| `gender` | `MALE`, `FEMALE`, `OTHER` (unchanged; still required on POST). On PATCH, a `gender` equal to what the key reads for the stored value changes nothing, so a shipped build re-sending `OTHER` keeps a stored `NON_BINARY` or `PREFER_NOT_TO_SAY`. Any other value is stored as sent. |
| `genderIdentity` (new, optional) | `MALE`, `FEMALE`, `NON_BINARY`, `PREFER_NOT_TO_SAY`; stored as sent and wins over `gender`. With both in a body they must agree (`NON_BINARY` and `PREFER_NOT_TO_SAY` go with `OTHER`), else 400 on `genderIdentity`. |
| `availabilityStatus` | `OPEN`, `LIMITED`, `NOT_AVAILABLE`, or null (stores `OPEN`); an old build's `BUSY` and `NOT_LOOKING` are stored as sent. |
| `availableFrom` (new) | `YYYY-MM-DD` or null; only with `availabilityStatus` `LIMITED` or `NOT_AVAILABLE` in the same body; after today (Cairo) and at most 366 days ahead. Every `availabilityStatus` write sets it (no date when absent). |
| `busyUntil` (old builds) | Only with `BUSY` (required there), from today up to 365 days ahead, as before. |
| `travelReadiness` | `OWN_GOVERNORATE`, `ALL_EGYPT`, `SELECTED_GOVERNORATES`, or null; an old build's `INTERNATIONAL` is stored as sent. `openToTravel` is still derived (false only for `OWN_GOVERNORATE`). |
| `travelGovernorates` (new) | governorate keys (`EgyptGovernorates`), deduplicated; only in a body with `travelReadiness`. With `SELECTED_GOVERNORATES` it must be a non-empty list, or absent to keep the stored list (an old build re-sending the value it read); absent with no stored list is 400. With any other value it must be absent, null or `[]`, and the stored list is cleared. |
| `eyeColor`, `hairColor` | the new values are accepted. |
| `build` (new) | a `BodyBuild` value or null. |
| `skillsDetailed[].level` | a current rung of the skill's scale or a legacy level of that scale (kept as sent). |

### `PATCH /v1/talents/me/privacy` (TALENT)

`visibility`: `PUBLIC`, `VERIFIED_PRODUCERS`, `HIDDEN`, or an old build's `APPLICATIONS_ONLY`, stored
as sent (every rule treats it as `HIDDEN`). Still 409 `TALENT_PROFILE_HIDDEN_BY_MODERATION` while an
admin hide holds; switching between `APPLICATIONS_ONLY` and `HIDDEN` is not a change for that check.

### `GET /v1/talents` (PRODUCER, search)

New optional query parameters, combined with AND and with the existing ones:

- `gender`: any stored value. `OTHER` (an old build's filter) finds everyone the `gender` key shows as
  `OTHER` (`OTHER`, `NON_BINARY`, `PREFER_NOT_TO_SAY`); a new value finds the talents whose
  `genderIdentity` reads it, so `PREFER_NOT_TO_SAY` also finds a stored `OTHER`.
- `eyeColor`, `hairColor`, `build`, `clothingSize`: exact match; a talent with no value does not
  match.
- `languageLevel`, `experienceLevel`, `professionalLevel`, `licenceLevel`, `stuntLevel`,
  `accentLevel`: a current rung of that scale (else 400). Matches a talent with at least one pick on
  that scale ranked that rung or higher.
- Unchanged: who is listed (now by the visibility rule below), blocks, minors, soft delete, moderation
  hide, the playing-age and hidden-age rules of `ageMin` / `ageMax`, ready-first order for a tab
  category, the cursor.

### `POST /v1/projects/:projectId/roles`, `PATCH /v1/roles/:id` (PRODUCER, owner)

New optional fields; on PATCH absent leaves the value, null means any:

- `eyeColor`, `hairColor`, `build`, `clothingSize`: a value of that list.
- the six level fields: a current rung of the field's scale (a legacy level is 400).
- `gender` is unchanged (`MALE`, `FEMALE` or null).

Changing any of them on a live role is a change to the role's terms, with the same re-review rule as
the other look criteria (height, weight).

### `GET /v1/discover/roles` and saved searches

The `gender` filter takes any stored value and compares on the `gender` list: `OTHER` and
`NON_BINARY` both find a role stored `OTHER` (only rows from before production round 1). Saved
searches keep the filter they hold.

### Views

- `TalentPublicView` (every audience) and the applicant preview in application views: `gender` stays
  `MALE`, `FEMALE` or `OTHER` (`NON_BINARY` and `PREFER_NOT_TO_SAY` read `OTHER`). New optional key
  `genderIdentity`: `MALE`, `FEMALE`, `NON_BINARY` or `PREFER_NOT_TO_SAY` (a stored `OTHER` reads
  `PREFER_NOT_TO_SAY`: it never said which identity).
- `travelReadiness` and the owner's `visibility` carry the stored value, old values included (shipped
  builds know them; they show `VERIFIED_PRODUCERS` and `SELECTED_GOVERNORATES` without refusing a
  save). Newer builds read them with `coerceTravelReadiness` / `coerceProfileVisibility`.
- `availabilityStatus` (no shipped build reads it) is on the new list: `OPEN`, `LIMITED` or
  `NOT_AVAILABLE`. A `BUSY` through day D reads `NOT_AVAILABLE` with `availableFrom` D + 1 while D is
  today or later, then `OPEN`; `NOT_LOOKING` reads `NOT_AVAILABLE` with no date; once `availableFrom`
  has come it reads `OPEN` with no date. `busyUntil` is the day before `availableFrom`, or null.
- New optional keys `availableFrom`, `travelGovernorates`, `build`, shared with producers and admins
  like `travelReadiness`. `eyeColor` and `hairColor` can carry the new values (shipped builds show an
  unknown colour and send it back only when changed).
- `RoleView`, `DiscoverRoleView`: `gender` on the `gender` list; new optional keys for the ten
  criteria (null = any).
- Admin user view: `visibility` as stored.
- `GET /v1/taxonomy/skills`: `levelScales` gains `STUNT` and `ACCENT`, the new rungs and labels, the
  legacy levels inside `levels`, and the optional `legacyLevels`. The ETag is
  `"skills-r<revision>-l<tag>"`, where the tag is a short hash of the served level scales, so a copy
  validated by the revision alone (the previous API's ETag) is refreshed. Migration 2 also bumps the
  revision.

## "Verified producers only"

A **verified producer** is one whose verification is live right now: `ProducerProfile.verified` is
true and `verificationExpiresAt` is null or still ahead (`isApprovalLive` in
`src/modules/verification/producer-verification.policy.ts`, the same rule as the badge). A lapsed
approval does not count. This is stricter than the weight reveal, which keeps "ever verified".

A `VERIFIED_PRODUCERS` talent is listed like `PUBLIC` for a verified producer and like `HIDDEN` for
anyone else: an unverified producer opens the profile only through the talent's own live
application or a booking with them. Anonymous callers and other talents see `PUBLIC` only. Admins see
everyone. `APPLICATIONS_ONLY` is listed for nobody, exactly like `HIDDEN`. The helpers are in
`src/modules/talent/helpers/visibility.ts`.

Every place a producer can list or open a talent profile:

| Path | Code | Rule |
|---|---|---|
| `GET /v1/talents` | `TalentRepository.search` | `visibility` in `PUBLIC` (+ `VERIFIED_PRODUCERS` for a verified producer) |
| `GET /v1/talents/:id`, `/by-slug/:slug`, credits, `GET /v1/public/talents/...` read by a producer | `TalentService.assertProducerMayView` | listed for the producer, or a booking, or a live application |
| Saved talent: `POST /v1/talents/:id/save`, `GET /v1/producers/me/saved-talent` | `SavedTalentService`, `openableByProducer` | the same rule (the list in SQL) |
| `GET /v1/invitations/roles?talentId=` | profile read gate; `canInvite` | inviting needs the talent listed for the producer |
| `POST /v1/invitations` | `InvitationService` | the same |
| Applicant lists and application views | the application | unchanged: the talent applied |
| Client links (`/p/:token` and the link views) | `client-link.eligibility` `entryAudience`, `isEntryVisible` | an applicant shows only where listed for the link's producer: `PUBLIC`; `VERIFIED_PRODUCERS` only while that producer is verified now; never `HIDDEN` or `APPLICATIONS_ONLY` |
| Role-match alerts to talent | `DiscoveryRepository.findMatchingTalentUsers` | a `VERIFIED_PRODUCERS` talent is alerted only for a verified producer's roles |
| Anonymous and other-talent reads | `assertReadableByViewer` | `PUBLIC` only (unchanged) |
| A producer without a producer profile | `assertProducerMayView` | `PUBLIC` only (unchanged) |
| Referral check screen | `inviterIsPublic` | `PUBLIC` only (unchanged) |
| Messaging, bookings, ratings | the relation | unchanged |
| Admin reads | | everyone (unchanged) |

Applying: `HIDDEN` (and `APPLICATIONS_ONLY`) no longer refuses `POST /v1/roles/:id/apply` (it was 403
`APPLICATION_NOT_ALLOWED` for `HIDDEN`). An application shows the talent to that one producer only;
other producers, search and client links still leave the talent out.

## Matching (the talent-side role score)

- New facets: `appearance` (the role's eye colour, hair colour, build and size against the talent's;
  a blank talent value is not scored, like height and weight) and `skillLevel` (the share of the
  role's level criteria the talent meets, by the "at least" rule). A facet is left out when the role
  sets none of it, so roles without the new criteria score as before.
- Weights: skills 0.18 → 0.14, skill level 0.04; height 0.04 → 0.03, weight 0.04 → 0.03, appearance
  0.02. The others are unchanged and they still sum to 1. Gender and age each still outweigh all the
  look facets together.
- Gender is compared on the `gender` list (`roleGenderTakes`), in the score and in role-match alerts:
  a role stored `OTHER` takes a talent stored `OTHER`, `NON_BINARY` or `PREFER_NOT_TO_SAY`, as before.
- Kept: playing age and hidden age, the gender-mismatch cap, the not-ready cap, minors.

## What a shipped build sees

- Sending: every old value is still accepted and stored as sent; `busyUntil` with `BUSY` still works.
  A profile save that re-sends `gender: OTHER` keeps a stored new gender; legacy skill levels survive
  because they stay in the served ladders.
- Reading: keys keep their names, types and lists where the build checks them (`gender`). New values
  can appear in `travelReadiness` (`SELECTED_GOVERNORATES`), owner `visibility`
  (`VERIFIED_PRODUCERS`), `eyeColor`, `hairColor` and `availabilityStatus`; the build shows them and
  does not refuse a save over them.

## The value mapping migration

`20261221122000_ux_b3a_value_lists_mapping` moves every stored old value to its new value, as the
mapping table says: talent gender, role gender, the `gender` of a saved search's filters, visibility,
availability (with `busyUntil` and `availableFrom`) and travel. Skill levels, colours and sizes are
not touched.

- It merges only after the mapping is approved and a mobile build that knows the new values is the
  minimum version: a shipped build would otherwise read a mapped value it does not know, or write the
  old one back.
- `lock_timeout = '5s'`; it locks `TalentProfile`, `Role` and `SavedSearch` against writes (reads go
  on) while it copies and updates.
- Before changing a row it copies every column value that changes into `ValueMappingBackup`
  (`mapping` = `ux_b3a`, `tableName`, `rowId`, `column` — `filters.gender` for a saved search —,
  `oldValue`, `newValue`, `mappedAt`). An availability change records all three columns of the row.
- Idempotent: a second run finds no old value, copies nothing and changes nothing. The same file can be
  run again by hand to map rows written later with old values.
- Undo: `scripts/ux-b3a-value-mapping-undo.sql` (run with `psql -1`) puts every backed-up value back
  where the row still holds what the mapping wrote, keeps a value changed since, and removes the
  backup rows it applied. It is safe only while the API still accepts the old values.
- Once it has run and the minimum mobile version knows the new values, the old-value compatibility
  described above (old values accepted on input, old values read as new ones in rules and filters)
  can be removed in a later step. This migration removes none of it.

## Rollout

The previous API revision keeps running during the deploy. Migrations 1 and 2 store no new enum value
and rewrite no row, so every row it reads is one it knows, and rows it writes are valid for this
release. The old-value compatibility here stays until the follow-up value-mapping migration has run
and a build that knows the new values is the minimum version.
