# UX phase B3a: value lists, old-value mapping, role criteria, search filters

Step B3a of the UX phase. It changes the value lists for gender, availability, travel and profile
visibility, adds look and level lists (eyes, hair, build, wardrobe size, and six level lists on the
skill level scales), maps every stored old value onto the new lists, lets a role ask for the new
criteria, and lets a producer search by them. Out of scope here (other steps): new measurements, the
voice sample, producer profile fields, finishing or archiving a project.

## Rules used for every list

- New values are added to the existing Postgres enums with `ALTER TYPE ... ADD VALUE`. No enum value
  is dropped: Postgres cannot drop one, and the previous API revision still knows the old ones during
  the rollout.
- The shared `*Values` lists in `src/shared/enums` hold only the current values. Old values are in
  `Legacy*Values`, and the `*InputValues` lists accept both. Input schemas coerce an old value to its
  new value (`coerceGender`, `coerceRoleGender`, `coerceProfileVisibility`, `coerceTravelReadiness`,
  `coerceAvailabilityWrite`), so an old build can still send it. Nothing new is ever stored with an
  old value.
- Reads coerce too. A row the previous revision writes with an old value during the deploy window
  reads as the mapping migration would map it, in every response, filter and score.
- Mapping rules: never widen who can see a person, never invent a fact about a person, otherwise the
  closest meaning. "Exact" below means the meaning is the same; "closest" means it is not quite.
- Existing response keys keep their name and type (a string enum). New values can appear in them, as
  new talent categories did in round 4: an old build shows an unknown value by its wire value or as
  unknown, it does not drop the payload. New keys are optional in the shared schemas.

## Old → new mapping

| List | Old value (stored, or sent by an old build) | New value | Exact? | Why |
|---|---|---|---|---|
| Gender (talent) | `MALE`, `FEMALE` | same | exact | |
| | `OTHER` | `PREFER_NOT_TO_SAY` | closest | `OTHER` never said which identity; `NON_BINARY` would invent one. |
| | — | `NON_BINARY` (new) | | |
| Gender (role) | `MALE`, `FEMALE` | same | exact | Role writes still take only `MALE` / `FEMALE` (or null = any). |
| | `OTHER` (old rows only) | `NON_BINARY` | closest | A role written for "other" asks for someone who is neither male nor female. |
| Gender filter, talent search (`GET /v1/talents`) | `OTHER` | `PREFER_NOT_TO_SAY` | closest | Same rule as the profile, so an old filter finds the same people. |
| Gender filter, role feed (`GET /v1/discover/roles`) and stored saved searches | `OTHER` | `NON_BINARY` | closest | It matches `Role.gender`, so it maps like the roles it finds. |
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
A stored level value never changes (taxonomy rule), so the migration rewrites no level. A value that
left its ladder stays valid on its scale as a **legacy level**: accepted on input and kept as sent,
read back as stored, and ranked as the rung named below by filters, role criteria and match scoring
(`LEGACY_SKILL_LEVELS` in `src/shared/taxonomy/skills.ts`). `GET /v1/taxonomy/skills` lists them per
scale in the optional `levelScales[].legacyLevels` (`value`, `label`, `rankAs`), so a picker offers
only the current rungs.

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

Three migrations, each its own transaction (Postgres cannot use a new enum value in the transaction
that adds it):

1. `20261221120000_ux_b3a_value_lists`: the new enum values (`Gender`, `ProfileVisibility`,
   `AvailabilityStatus`, `TravelReadiness`, `EyeColor`, `HairColor`, `SkillLevelScale`). Idempotent.
2. `20261221121000_ux_b3a_value_lists_columns`: type `BodyBuild`; columns and CHECKs.
3. `20261221122000_ux_b3a_value_lists_mapping`: the old-value mapping above, in one `DO` block that
   works on the Cairo calendar day and logs a row count per rule. Idempotent: it can be re-run by hand
   to map rows the previous revision wrote during the rollout.

| Table | Column | Type | Default |
|---|---|---|---|
| TalentProfile | `availableFrom` | date, nullable | null |
| TalentProfile | `travelGovernorates` | text[] | `{}` |
| TalentProfile | `build` | `BodyBuild`, nullable | null |
| Role | `eyeColor`, `hairColor`, `build`, `clothingSize` | enum, nullable | null (any) |
| Role | `languageLevel`, `experienceLevel`, `professionalLevel`, `licenceLevel`, `stuntLevel`, `accentLevel` | text, nullable (a current rung of the scale) | null (any) |

CHECKs (not in the Prisma model, so `prisma migrate diff` shows no drift), each added `NOT VALID`
then validated:

- `TalentProfile_available_from_with_status`: `availableFrom` only with `LIMITED` or `NOT_AVAILABLE`.
- `TalentProfile_travel_governorates_with_selected`: `travelGovernorates` is non-empty exactly when
  `travelReadiness` is `SELECTED_GOVERNORATES`.

`busyUntil` stays, deprecated: the new revision never writes BUSY or a `busyUntil`, and the previous
revision still selects it. The B1 CHECK on it still holds.

## Endpoints

Errors: 400 `VALIDATION_FAILED` with `details.field`, 401 `UNAUTHORIZED`, 403 `FORBIDDEN` for the
wrong role, other codes unchanged. No new error codes.

### `POST /v1/talents/me`, `PATCH /v1/talents/me` (TALENT)

New or changed fields; on PATCH absent leaves the value, null erases it:

| Field | Rule |
|---|---|
| `gender` | `MALE`, `FEMALE`, `NON_BINARY`, `PREFER_NOT_TO_SAY`; `OTHER` stores `PREFER_NOT_TO_SAY`. |
| `availabilityStatus` | `OPEN`, `LIMITED`, `NOT_AVAILABLE`, or null (stores `OPEN`). `BUSY` and `NOT_LOOKING` are mapped as above. |
| `availableFrom` (new) | `YYYY-MM-DD` or null; only with `availabilityStatus` `LIMITED` or `NOT_AVAILABLE` in the same body; after today (Cairo) and at most 366 days ahead. Every `availabilityStatus` write sets it (no date when absent). |
| `busyUntil` (old builds) | Only with `BUSY` (required there), from today up to 365 days ahead, never together with `availableFrom`. Stored as `availableFrom` = `busyUntil` + 1 day; `busyUntil` itself is never stored. |
| `travelReadiness` | `OWN_GOVERNORATE`, `ALL_EGYPT`, `SELECTED_GOVERNORATES`, or null; `INTERNATIONAL` stores `ALL_EGYPT`. `openToTravel` is still derived (false only for `OWN_GOVERNORATE`). |
| `travelGovernorates` (new) | governorate keys (`EgyptGovernorates`), deduplicated; only in a body with `travelReadiness`. With `SELECTED_GOVERNORATES` it must be a non-empty list, or absent to keep the stored list (an old build re-sending the value it read); absent with no stored list is 400. With any other value it must be absent, null or `[]`, and the stored list is cleared. |
| `eyeColor`, `hairColor` | the new values are accepted. |
| `build` (new) | a `BodyBuild` value or null. |
| `skillsDetailed[].level` | a current rung of the skill's scale or a legacy level of that scale (kept as sent). |

### `PATCH /v1/talents/me/privacy` (TALENT)

`visibility`: `PUBLIC`, `VERIFIED_PRODUCERS`, `HIDDEN`; `APPLICATIONS_ONLY` stores `HIDDEN`. Still
409 `TALENT_PROFILE_HIDDEN_BY_MODERATION` while an admin hide holds.

### `GET /v1/talents` (PRODUCER, search)

New optional query parameters, combined with AND and with the existing ones:

- `gender`: the new values; `OTHER` searches `PREFER_NOT_TO_SAY`.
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

### Views

- `TalentPublicView`: `gender`, `travelReadiness`, `eyeColor`, `hairColor` and the owner's
  `visibility` can carry the new values. `availabilityStatus` is the effective value (`OPEN`,
  `LIMITED` or `NOT_AVAILABLE`; once `availableFrom` has come it reads `OPEN` with no date).
  New optional keys `availableFrom`, `travelGovernorates`, `build`, shared with producers and admins
  like `travelReadiness`. `busyUntil` stays for old builds: the day before `availableFrom`, or null.
- `TalentSearchRow.gender`: the new values.
- `RoleView`, `DiscoverRoleView`: `gender` reads `NON_BINARY` for an old `OTHER` row; new optional
  keys for the ten criteria (null = any).
- `GET /v1/discover/roles` `gender` filter and saved-search filters: the new values; `OTHER` reads
  `NON_BINARY`.
- `GET /v1/taxonomy/skills`: `levelScales` gains `STUNT` and `ACCENT`, the new rungs and labels, and
  the optional `legacyLevels`.

## "Verified producers only"

A **verified producer** is one whose verification is live right now: `ProducerProfile.verified` is
true and `verificationExpiresAt` is null or still ahead (`isApprovalLive` in
`src/modules/verification/producer-verification.policy.ts`, the same rule as the badge). A lapsed
approval does not count. This is stricter than the weight reveal, which keeps "ever verified".

A `VERIFIED_PRODUCERS` talent is listed like `PUBLIC` for a verified producer and like `HIDDEN` for
anyone else: an unverified producer opens the profile only through the talent's own live
application or a booking with them. Anonymous callers and other talents see `PUBLIC` only. Admins see
everyone. The helpers are in `src/modules/talent/helpers/visibility.ts`.

Every place a producer can list or open a talent profile:

| Path | Code | Rule |
|---|---|---|
| `GET /v1/talents` | `TalentRepository.search` | `visibility` in `PUBLIC` (+ `VERIFIED_PRODUCERS` for a verified producer) |
| `GET /v1/talents/:id`, `/by-slug/:slug`, credits, `GET /v1/public/talents/...` read by a producer | `TalentService.assertProducerMayView` | listed for the producer, or a booking, or a live application |
| Saved talent: `POST /v1/talents/:id/save`, `GET /v1/producers/me/saved-talent` | `SavedTalentService`, `openableByProducer` | the same rule (the list in SQL) |
| `GET /v1/invitations/roles?talentId=` | profile read gate; `canInvite` | inviting needs the talent listed for the producer |
| `POST /v1/invitations` | `InvitationService` | the same |
| Applicant lists and application views | the application | unchanged: the talent applied |
| Client links | `client-link.eligibility` `isEntryVisible` | HIDDEN applicants are left out (an old `APPLICATIONS_ONLY` row reads HIDDEN); `VERIFIED_PRODUCERS` applicants show like `PUBLIC` ones, since they applied |
| Role-match alerts to talent | `DiscoveryRepository.findMatchingTalentUsers` | a `VERIFIED_PRODUCERS` talent is alerted only for a verified producer's roles |
| Anonymous and other-talent reads | `assertReadableByViewer` | `PUBLIC` only (unchanged) |
| A producer without a producer profile | `assertProducerMayView` | `PUBLIC` only (unchanged) |
| Referral check screen | `inviterIsPublic` | `PUBLIC` only (unchanged) |
| Messaging, bookings, ratings | the relation | unchanged |
| Admin reads | | everyone (unchanged) |

Applying: `HIDDEN` no longer refuses `POST /v1/roles/:id/apply` (it was 403
`APPLICATION_NOT_ALLOWED`). An application shows the talent to that one producer only, which is what
`APPLICATIONS_ONLY`, now `HIDDEN`, allowed.

## Matching (the talent-side role score)

- New facets: `appearance` (the role's eye colour, hair colour, build and size against the talent's;
  a blank talent value is not scored, like height and weight) and `skillLevel` (the share of the
  role's level criteria the talent meets, by the "at least" rule). A facet is left out when the role
  sets none of it, so roles without the new criteria score as before.
- Weights: skills 0.18 → 0.14, skill level 0.04; height 0.04 → 0.03, weight 0.04 → 0.03, appearance
  0.02. The others are unchanged and they still sum to 1. Gender and age each still outweigh all the
  look facets together.
- Kept: playing age and hidden age, the gender-mismatch cap, the not-ready cap, minors.
- A talent who prefers not to say their gender does not match a gendered role, as `OTHER` did not.

## What an old build sees

- Sending: every old value is still accepted, and `busyUntil` with `BUSY` still works.
- Reading: keys keep their names and types. New values can appear in `gender`,
  `availabilityStatus`, `travelReadiness`, `visibility` (owner), `eyeColor`, `hairColor`, and role
  `gender` (old rows only). `busyUntil` carries the day before `availableFrom`. Legacy levels read
  back as stored.
- An old build that re-saves a profile may send back a value it does not know (accepted) or drop it.

## Rollout

Between the migrations and the new revision serving, the previous revision can meet new enum values
in rows (its Prisma client does not know them), as with the round-2 dialect migrations, and can still
write old values. The new revision reads old values mapped, and the mapping migration's SQL can be
re-run by hand to map rows written in that window.
