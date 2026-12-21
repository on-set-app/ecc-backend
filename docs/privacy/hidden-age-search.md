# Privacy: hidden age in producer talent search

A privacy fix to producer talent search, built on the playing-age matching of B3
(docs/profile-phase/B3-playing-age.md). No migration, no new endpoint, no API shape change.

## The problem

`GET /v1/talents` takes `ageMin` / `ageMax`. B3 matches an adult who has no playing age on their real
age (dob). A talent who turned on "hide my age" (`hideAge`) shows neither `age` nor `ageBucket` on their
profile or search row. A producer could still find their exact age by searching
`ageMin = ageMax = N` for each N and watching when they appear.

## The rule (approved by the product owner)

With an age filter (`ageMin`, `ageMax` or both), producer talent search sorts talents into four groups:

| Group | Who | Matched on |
|---|---|---|
| 1 | Adult with a playing age | The playing age (overlap with the range), whatever `hideAge` says. Unchanged from B3. |
| 2 | Minor (by `isMinor` or by a dob under 18), shown only with guardian consent as before | dob, whatever `hideAge` says. Producers casting children need it. Unchanged. |
| 3 | Adult with no playing age, `hideAge = false` | dob. Unchanged. |
| 4 | Adult with no playing age, `hideAge = true` | Nothing: left out of the search. |

"Adult" is B3's test, by the flag AND the dob: `isMinor = false` and dob on or before
`adultCutoff(now)`. "No playing age" means either playing-age column is null (the schema keeps them
both-or-neither; a half-set row counts as none, as in `roleAgeFits`).

Without an age filter nothing changes: group 4 appears in every search exactly as before (name,
category, gender, governorate, travel, and no filter at all).

## The change

`src/modules/talent/talent.repository.ts` `ageRangeWhere`: the dob branch's alternatives are now "a
minor by flag or dob" OR "no playing age AND `hideAge = false`". The playing-age branch is unchanged.
The SQL Prisma emits for `ageMin=25&ageMax=35`:

```sql
AND (("isMinor" = false AND "dob" <= $adultCutoff
      AND "playingAgeMin" IS NOT NULL AND "playingAgeMin" <= 35
      AND "playingAgeMax" IS NOT NULL AND "playingAgeMax" >= 25)
  OR (("isMinor" = true OR "dob" > $adultCutoff
       OR ("hideAge" = false
           AND ("playingAgeMin" IS NULL OR "playingAgeMax" IS NULL)))
      AND "dob" >= $older AND "dob" <= $younger))
```

The first branch is group 1. The second is groups 2 and 3. No talent is in both. Group 4 is in neither.
`hideAge` is NOT NULL (default false). The dob bounds and the adult cutoff are unchanged.

Indexes: none of these columns is indexed for this query. The condition stays a row filter on the same
access path (`(deletedAt, lastActiveAt, id)`, `hiddenAt`, the categories GIN), as in B3.

What this leaves: a producer can still learn that a talent hides their age and has no playing age (they
vanish whenever any age filter is on). That reveals the setting, not the age, and a profile already
shows that the age is hidden.

## Other places that filter or rank talents by age

Searched across `src/` for `ageMin` / `ageMax`, `dob` comparisons in Prisma `where` / `orderBy`, raw
SQL on `dob`, and every `talentProfile.findMany` / `count`. Producer talent search is the only place that
filters talents by an age range for another user, and nothing ranks talents by age.

| Place | What it does with age | Rule applies? |
|---|---|---|
| Producer talent search (`GET /v1/talents`, `talent.repository.ts` `search` / `ageRangeWhere`) | Filters by `ageMin` / `ageMax`. | Yes: changed. |
| Invite sheet and invitations (`invitation.service.ts`, `invitation.repository.ts`) | Lists the producer's open roles for one talent. The role's `ageMin` / `ageMax` only feed the "role targets under 18, so closed" check. | No: no talent age filter. Unchanged. |
| Applicant lists (`ListProjectApplicationsQuery`, `application.repository.ts`) | Folder, role, TRUST / NEWEST order: verification, skill hits, recency. | No: no age filter or age order. Unchanged. |
| Applicant preview (`application.mapper.ts` `ageYears`) | Shows the applicant's real age, without applying hideAge. | Not a filter. Out of scope here (flagged in B3). Unchanged. |
| Client links (`client-link.eligibility.ts`, `client-link.repository.ts`) | Talents are picked one by one; `isUnderage` hides minors (real age); `publicAge` is null with hideAge. Ordered by position. | No: no age filter or age order. Unchanged. |
| Role-match alerts (`role-match.listener.ts`, `DiscoveryRepository.findMatchingTalentUsers`) | Talents for a new project's roles, by category and gender; most recently active first. | No: no age. Unchanged. |
| Talent saved searches and their alerts (`saved-search/*`) | The talent's own role searches; no age facet. `isEligibleRecipient` skips minors by real age. | No: a talent searching roles, not talents. Unchanged. |
| Discover feed match score (`discovery.service.ts` `toMatchInput`) | Scores roles against the talent's own age or playing age. | No: only the talent sees it. Unchanged. |
| Close-minor-roles script (`minor-roles-cleanup.ts` `minorTalentWhere`) | Finds minors by flag or dob to withdraw their applications. | No: a safety script, not a search. Unchanged. |
| Admin user list (`AdminUserListQuery`: q, role, hidden) and admin user detail (shows dob) | No age filter or order; the detail shows dob to admins. | Out of scope (admin). Unchanged. |
| Saved talent (producer favourites, step B5) | Not on this branch. | To check when B5 merges: it has no age filter in its contract. |

## Tests

- `src/modules/talent/talent.repository.spec.ts`: the full where shape with the `hideAge` term (both
  ends, `ageMin` only, `ageMax` only), and one test per group: group 1's branch has no `hideAge`; group 2's
  minor alternatives are `minorTalentWhere`'s, standalone; the only other way into the dob branch is "no
  playing age AND `hideAge = false`" (groups 3 and 4); no range, no condition.
- `test/integration/hidden-age-search.spec.ts` (new, real Postgres, `GET /v1/talents`):
  - a hidden-age adult with no playing age is absent for `ageMin = ageMax = 40` (their age), a wide
    range, `ageMin` only and `ageMax` only, and for the exact ages around theirs;
  - they are present with no age filter, with a name search, and with category and gender;
  - a hidden-age adult with a playing age is found by the playing age and not by the real age;
  - a hidden-age minor, by flag (consented) or by dob (flag false), is still found by real age (`15–17`,
    `16–16`, `ageMax = 17`) and left out of an adult range;
  - an adult who shows their age is matched on dob as before.
  Without the fix, the first test fails and the other four pass (they guard the unchanged groups).
- `test/integration/playing-age-matching.spec.ts` (B3) passes unchanged: none of its cases searched for a
  hidden-age adult without a playing age.
