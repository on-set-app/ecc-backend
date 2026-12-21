# Talent profile phase — B3: playing-age matching

Step B3 of the talent profile phase. B1 added the talent's playing age (`TalentProfile.playingAgeMin` /
`playingAgeMax`: both or neither, 13–99, min ≤ max, held by the CHECK `TalentProfile_playing_age_pair`).
B3 makes matching use it. The contract is the "B3" section of the phase contract.

No migration, no new endpoint, no API shape change.

## The rule

Wherever a role's age range is compared with a talent's age:

- **An adult with a playing age:** the role fits when the two ranges overlap. Bounds are inclusive, so
  touching edges count (a talent who plays 35–40 fits a 25–35 role). An open role end (or an open end of
  a search range) is unbounded. The talent's real age is not read.
- **Everyone else** (no playing age, or a minor): the real age from `dob` is used exactly as before. That
  includes today's handling of a missing dob, hideAge and minors. A minor's playing age is stored and
  shown on their profile, but never used for matching: a 16-year-old who plays 18–25 is matched as 16.

**A playing age counts only for an adult by both the flag and the dob:** `isMinor` is false and the dob
says 18 or over. Either one saying minor is enough to use the dob. The two can disagree on a legacy
row (an `isMinor = false` row whose dob makes them 16). The dob is fixed at signup, and signup requires
18+, so the API can't produce such a row. Elsewhere the code already treats the dob as the truth when
they disagree (`client-link.eligibility.ts` `isUnderage`, the apply guard, `minorTalentWhere`), and B3
follows it. A stale flag on someone who has since turned 18 is left as it is: they are still treated
as a minor, as everywhere else.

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

`src/modules/discovery/discovery.service.ts` `toMatchInput` passes the profile's playing age, or null for
a minor: `isMinor`, or `ageFromDob(dob, now) < TALENT_MIN_AGE_YEARS` (the apply guard's shape, with the
feed's own age helper). A minor is scored on dob as before. Every feed read goes through it: `GET /v1/discover/roles` in both sorts (including `?projectId=`), the role detail,
and the saved roles list, so `matchPct` (and the tier the app derives from it) follows the rule
everywhere. The score is shown only to the talent it describes, so it still uses their real age when
they hide it from others (as before).

### 2. Producer talent search `ageMin` / `ageMax` (`GET /v1/talents`)

`TalentSearchFilter` now carries the range once, in years: `ageRange?: {min?, max?}`.
`src/modules/talent/talent.service.ts` passes the query's `ageMin` / `ageMax` there and no longer converts
anything. `src/modules/talent/talent.repository.ts` `ageRangeWhere(range, now = new Date())` computes the
dob bounds itself, with the same formula and date source the service used (local calendar date of
`new Date()`, `ageMax + 1` years for the older bound, so the accepted off-by-a-day at the boundary is
unchanged).

It builds one condition, placed under the top-level `AND` next to the name search (so neither OR collides
with the minor-consent OR). The SQL Prisma emits for `ageMin=25&ageMax=35`:

```sql
AND (("isMinor" = false AND "dob" <= $adultCutoff
      AND "playingAgeMin" IS NOT NULL AND "playingAgeMin" <= 35
      AND "playingAgeMax" IS NOT NULL AND "playingAgeMax" >= 25)
  OR (("isMinor" = true OR "dob" > $adultCutoff
       OR ("hideAge" = false
           AND ("playingAgeMin" IS NULL OR "playingAgeMax" IS NULL)))
      AND "dob" >= $older AND "dob" <= $younger))
```

`$adultCutoff` is `adultCutoff(now)` from `project/minor-roles-cleanup.ts`, the cutoff and shape
`minorTalentWhere` uses (`isMinor OR dob > cutoff`). The two branches never overlap (`dob` and `isMinor`
are NOT NULL). The `hideAge` term is the hidden-age privacy fix
([docs/privacy/hidden-age-search.md](../privacy/hidden-age-search.md)): an adult who hides their age and
gave no playing age matches neither branch, so any search with an age range leaves them out. Before that
fix the dob branch took every adult without a playing age, and the two branches were exact complements. Both playing-age columns are tested on both branches, so a half-set row (which
the CHECK prevents) takes the dob branch, the same as `roleAgeFits`. One side alone drops the open end on both branches:

| Query | Adult with a playing age | Minors, and adults with no playing age who show their age (as before) |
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
consent. A consented minor (by flag or by dob) stays on the dob branch, so an age search reaches them only through their real
age, exactly as before B3: any range starting at 18 or above still leaves every minor out, whatever
playing age they set.

A hidden-age talent with a playing age is matched on the playing age only, so searching their real age
(`ageMin = ageMax = <real age>`) no longer finds them. A hidden-age adult without a playing age is left out
of every search with an age range (the privacy fix above); a hidden-age minor is still matched on dob.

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
  no playing age scores on dob; a minor's playing age is ignored, by the flag and by a dob under 18 with
  the flag false; a hidden-age talent's own feed scores the same, and no age key appears. `toMatchInput`
  directly: an adult keeps the playing age; the flag or a dob under 18 drops it; the 18th birthday
  itself counts as adult.
- `src/modules/talent/talent.repository.spec.ts`: `ageRangeWhere`'s shape (minor rule by flag and dob,
  matching `minorTalentWhere`, both columns, open ends) and its dob bounds against the pre-B3 formula,
  including the default clock.
- `src/modules/talent/talent.service.spec.ts`: the service passes the range in years and no dob bounds.
- `test/integration/playing-age-matching.spec.ts` (real Postgres): search finds a talent by playing age
  whom the real age would exclude and the reverse; partial overlaps and touching edges; `ageMin` only and
  `ageMax` only; name search and the minor-consent rule next to the range; a consented minor with an
  adult playing age is not returned by an adult range but is by their real age; the same for an
  `isMinor = false` row with a 16-year-old dob (out of `ageMin=18` and `20–30`, in `15–17`); a hidden-age
  talent with a
  playing age is not found by their real age; a hidden age stays null on a row found by playing age; no
  age filter returns everyone; the feed's `matchPct` follows the playing age (open role end included),
  stays on dob without one, and scores a minor (by flag or by dob) on dob.

## Decisions

- **Optional fields on the shared `TalentMatchInput`.** Shared code is copied to the apps; making the new
  fields required would break any app code that builds the type. The backend always sets them.
- **`roleAgeFits` is exported** so any later "fits role" check (an alert, a flag on the invite sheet) uses
  the same rule instead of restating it.
- **The playing age is honoured for adults only** (review decision). Without this, a consented minor who
  set an adult playing age would be returned by adult age searches with no minor flag and a null
  `ageBucket`. A second review made it hold by the dob as well (see the rule above).
- **One source for the search range.** The repository takes the range in years and derives the dob bounds
  itself, so the two branches can't drift apart.
- **Hidden-age adults without a playing age** were still filtered by dob in B3. The privacy fix that
  followed leaves them out of age searches instead; see docs/privacy/hidden-age-search.md.
