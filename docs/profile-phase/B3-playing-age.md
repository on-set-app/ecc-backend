# Talent profile phase — B3: playing-age matching

Step B3 of the talent profile phase. B1 added the talent's playing age (`TalentProfile.playingAgeMin` /
`playingAgeMax`: both or neither, 13–99, min ≤ max, held by the CHECK `TalentProfile_playing_age_pair`).
B3 makes matching use it. The contract is the "B3" section of the phase contract.

No migration, no new endpoint, no API shape change.

## The rule

Wherever a role's age range is compared with a talent's age:

- **The talent has a playing age:** the role fits when the two ranges overlap. Bounds are inclusive, so
  touching edges count (a talent who plays 35–40 fits a 25–35 role). An open role end (or an open end of
  a search range) is unbounded. The talent's real age is not read.
- **The talent has no playing age:** the real age from `dob` is used exactly as before. That includes
  today's handling of a missing dob, hideAge and minors.

The real age stays hidden wherever it was hidden before. B3 changes which talents match, never what a
payload shows: a search row still carries `ageBucket` from the real age, and still null for hideAge and
minors.

## What changed

### 1. Discover feed match score and tier (`src/shared/matching/role-match.ts`)

- `TalentMatchInput` gains `playingAgeMin?` / `playingAgeMax?` (`number | null`). They are optional so
  any other caller of this shared file (mobile, admin) keeps compiling.
- New exported `roleAgeFits(role, talent): boolean | null` holds the rule. Null means there is nothing to
  compare: the role sets no age, or the talent has neither a playing age nor a usable age. Half a playing
  age (which the CHECK makes impossible) counts as none, so the real age is used.
- `scoreAge` now calls `roleAgeFits` (1 for true, 0 for false, null drops the facet as before). The
  weights, the denominator rule and the gender cap in `scoreRoleForTalent` are unchanged.

`src/modules/discovery/discovery.service.ts` `toMatchInput` passes the profile's playing age. Every feed
read goes through it: `GET /v1/discover/roles` in both sorts (including `?projectId=`), the role detail,
and the saved roles list, so `matchPct` (and the tier the app derives from it) follows the rule
everywhere. The score is shown only to the talent it describes, so it still uses their real age when
they hide it from others (as before).

### 2. Producer talent search `ageMin` / `ageMax` (`GET /v1/talents`)

`src/modules/talent/talent.service.ts` still turns the range into dob bounds (unchanged, including the
accepted off-by-a-day at the boundary) and now also passes the range in years. `TalentSearchFilter` gains
`ageMin?` / `ageMax?` next to `dobMin?` / `dobMax?`.

`src/modules/talent/talent.repository.ts` `ageRangeWhere` builds one condition, placed under the
top-level `AND` next to the name search (so neither OR collides with the minor-consent OR). The SQL
Prisma emits for `ageMin=25&ageMax=35`:

```sql
AND (("playingAgeMin" IS NOT NULL AND "playingAgeMin" <= 35 AND "playingAgeMax" >= 25)
  OR ("playingAgeMin" IS NULL AND "dob" >= $older AND "dob" <= $younger))
```

One side alone drops the open end on both branches:

| Query | Talent with a playing age | Talent without one (as before) |
|---|---|---|
| `ageMin` and `ageMax` | `playingAgeMin <= ageMax AND playingAgeMax >= ageMin` | `dob` between both bounds |
| `ageMin` only | `playingAgeMax >= ageMin` | `dob <= now − ageMin years` |
| `ageMax` only | `playingAgeMin <= ageMax` | `dob >= now − (ageMax + 1) years` |
| neither | no age condition | no age condition |

Indexes: there is no index on `dob`, so the age range was always a row filter over the access path the
rest of the query picks (`(deletedAt, lastActiveAt, id)`, `hiddenAt`, the categories GIN). The new OR is a
filter in the same place. `EXPLAIN` of the old and new conditions gives the same plan. The query without
an age range is unchanged (an empty `AND` adds nothing to the SQL).

Visibility rules are untouched: PUBLIC only, blocks, moderation, and minors only with approved guardian
consent. A minor's playing age never makes them visible.

## Age comparisons found and left alone

| Place | What it does | Why it stays on the real age (or is untouched) |
|---|---|---|
| Role-match alerts (`discovery/role-match.listener.ts`, `DiscoveryRepository.findMatchingTalentUsers`, `RoleMatchAlert`) | Alerts talents on project approval by category and gender. | It never compares age today. Adding an age filter would change who gets alerts, which B3 does not ask for. If an age check is added later, it should call `roleAgeFits`. |
| Talent saved-search alerts (`saved-search/saved-search-alert.service.ts`) | Counts new roles for the stored feed facets. | The facets have no age (category, gender, governorate, q, pay, project type). `isEligibleRecipient` uses the real age only to skip minors, which is a safety rule. |
| Producer invite sheet (`invitation.service.ts` `listInviteRoles`) | Lists the producer's open roles with APPLIED / INVITED / NONE. | No "fits role" flag. The role's `ageMin` / `ageMax` feed only `roleNotOpenReason` (a role whose range dips below 18 is closed), which is about the role, not the talent. |
| Apply guard (`application.service.ts` `apply`) | Blocks a minor from applying (real age or `isMinor`). | Safety rule on the real age. Age fit stays soft at apply (Decision F), so there is no role-age comparison. |
| Applicant ranking (`application.repository.ts` `TRUST_TIEBREAK`) | Verification, skill hits, recency. | Does not use age. |
| Applicant preview (`application.mapper.ts` `ageYears`) | Shows the applicant's real age to the producer. | A display, not a comparison. Unchanged. Note: it does not apply hideAge today; that predates B3 and is outside its scope. |
| Close-minor-roles script (`project/minor-roles-cleanup.ts`) | Closes roles under 18 and withdraws minors' applications by `isMinor` or dob. | Safety rule on the real age. |
| Client links (`client-link/client-link.eligibility.ts`) | `isUnderage` (real age) and `publicAge` (hidden with hideAge). | Safety rule and a display. No role comparison. |
| Role validation (`shared/dto/project.ts` `isAdultAgeRangeValid`, `project.service.ts`) | Every role targets 18+, min ≤ max. | Role-only. No talent involved. |
| Talent profile and search row (`talent.mapper.ts` `age`, `ageBucket`) | Shows the real age or its bucket, null for hideAge and minors. | A display. Unchanged, so the real age stays hidden where it was. |
| Talent signup (`talent.service.ts` create) | Sets `isMinor` from dob. | Real age by definition. |
| `MatchingWeights` (`shared/matching/weights.ts`) | The producer-side model. | Not wired anywhere and has no age input. |

## Tests

- `src/shared/matching/role-match.spec.ts`: `roleAgeFits` inside, covering, partial overlap at each end,
  touching edges (inclusive), disjoint on each side, open role ends, no role range, playing age over real
  age both ways, playing age with no dob, no playing age (including half a range) falls back to the real
  age, neither. `scoreRoleForTalent` with a playing age moves the score and tier; without one it scores
  exactly as before.
- `src/modules/discovery/discovery.service.spec.ts`: the feed reads the profile's playing age, both ways;
  no playing age scores on dob; a hidden-age talent's own feed scores the same, and no age key appears.
- `src/modules/talent/talent.service.spec.ts`: the service passes the range in years next to the dob
  bounds, including one open end alone.
- `test/integration/playing-age-matching.spec.ts` (real Postgres): search finds a talent by playing age
  whom the real age would exclude and the reverse; partial overlaps and touching edges; `ageMin` only and
  `ageMax` only; name search and the minor-consent rule next to the range; a hidden age stays null on a
  row found by playing age; no age filter returns everyone; the feed's `matchPct` follows the playing age
  (open role end included) and stays on dob without one.

## Decisions

- **Optional fields on the shared `TalentMatchInput`.** Shared code is copied to the apps; making the new
  fields required would break any app code that builds the type. The backend always sets them.
- **`roleAgeFits` is exported** so any later "fits role" check (an alert, a flag on the invite sheet) uses
  the same rule instead of restating it.
- **Two forms of the same range in `TalentSearchFilter`.** The dob conversion stays in the service as it
  was; the repository gets the years for the playing-age branch. Moving the conversion into the repository
  would have been tidier but would have touched more of `search()` than B3 needs while B4 is changing it.
- **Real-age behaviour of hidden-age talents is unchanged.** A hideAge talent without a playing age is
  still filtered by dob in producer search, as before.
