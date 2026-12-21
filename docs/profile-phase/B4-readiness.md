# Talent profile phase — B4: readiness per tab

Step B4 of the talent profile phase. Each profile tab a talent's categories open (Acting, Commercial,
Modeling) is "ready" once its checklist is done. Readiness shows on the owner's view as a checklist, on
producer-facing payloads as `tabReady`, caps the role match score, and lists ready talent first in producer
search. It never blocks applying or inviting. The contract is the "Shared vocabulary" and "B4" sections of
the phase contract. This page records what was built and the choices made where the contract left room.

## The rule (shared)

`src/shared/matching/readiness.ts`, used by the server and available to the apps:

| Tab | Item key | Done when |
|---|---|---|
| ACTING | `playing_age` | `playingAgeMin` and `playingAgeMax` are set |
| | `showreel` | a live VIDEO is the showreel |
| | `credit` | at least one credit: external, or On-Set (a COMPLETED booking, counted as the credits module counts it) |
| | `training` | at least one training entry |
| COMMERCIAL | `natural_photos` | at least 3 live NATURAL photos (`READINESS_NATURAL_PHOTOS_MIN`) |
| | `look_changes`, `recent_brands`, `not_open_to` | the section was saved at least once (`sectionsSavedAt`); `[]` counts as "none" |
| MODELING | `model_kind` | a specific kind: FASHION_MODEL, BEAUTY_MODEL, FITNESS_MODEL or PARTS_MODEL. MODEL alone does not count |
| | `sizes` | `clothingSize` and `shoeSizeEu` are set |
| | `digitals` | 4 live DIGITALS photos (`READINESS_DIGITALS_MIN`, every slot). An old-style register replaces the first digital, so the count stays the same; reaching 4 takes `addToSlot: true` adds |
| | `measurements` | `chestCm`, `waistCm` and `hipsCm` are set |

- `computeReadiness(input)` gives `[{tab, ready, done, total, items: [{key, done}]}]` for
  `talentTabs(categories)` only, in tab order, with the items in `READINESS_ITEMS` order.
- `tabReadyOf(categories, readyTabs)` gives `{TAB: boolean}` with one key per tab of the talent and no
  other key. A row read without `readyTabs` reads as ready for nothing.
- `roleMatchedTabs(roleCategories, talentCategories)` gives the talent's tabs that a role reaches: the tab of
  each talent category that the shared `categoriesMatch` rule pairs with a role category. A MODEL role
  therefore reaches a FASHION_MODEL talent's Modeling tab, and a category with no tab reaches nothing.
- `notReadyForRole(roleCategories, talentCategories, readyTabs)` is true when the role reaches at least one
  of the talent's tabs and the talent is ready for none of them. `readyTabs` undefined means "unknown", and
  then it is never true.

## Database (migration `20261219151000_profile_readiness`)

Additive only.

| Table | Column | Type | Default |
|---|---|---|---|
| TalentProfile | `readyTabs` | enum array `ProfileTab[]` (ACTING, COMMERCIAL, MODELING), GIN index | `{}` |
| TalentProfile | `sectionsSavedAt` | jsonb `{lookChanges?, recentBrands?, notOpenTo?}` with ISO stamps | `{}` |

Backfill:

- `readyTabs` stays `{}`, and that is exact. Every tab needs at least one input that is new in this phase and
  has no value on any row yet. Acting needs a playing age and a training entry, and Modeling needs chest,
  waist and hips. These are B1 columns (`20261219150000_profile_talent_data`, the same release), and they
  are null or empty on every row. Commercial needs sections saved, and only writes from now on stamp them.
  **This holds only while B1 and B4 ship together.** If B1 goes live first, talents can fill those fields
  before B4 runs, and the stored value must then be recomputed once. One option is a one-off that calls
  `syncReadyTabs` for each talent. That one-off is not built.
- `sectionsSavedAt.lookChanges` is stamped with `updatedAt` where `lookChanges` is already non-empty, since
  those talents answered the section. An empty list may never have been asked, so it stays unstamped.
  `recentBrands` and `notOpenTo` are new fields, so they are never stamped by the backfill.

`prisma migrate diff` against the schema shows no drift.

## sectionsSavedAt

`POST` and `PATCH /v1/talents/me` stamp a section whenever the body carries its key. `[]`, an unchanged
value and `null` (which B1 stores as `[]`) all count. So does a `recentBrands` list whose entries are all
older than the window: B1 drops them on write and stores `[]`, but the section was still answered. The
three items read only the stamp, never the list, so "saved" never means "has entries". One write gives
all of its stamps the same time. A PATCH merges its stamps into the stored object with jsonb `||` in the
same transaction as the update, so two concurrent PATCHes that stamp different sections never lose a
stamp. A stored value that is not an ISO datetime reads as "never saved". It is not an error.

## Stored readiness (`readyTabs`)

`syncReadyTabs(tx, talentId)` (`src/modules/talent/helpers/readiness.ts`) recomputes the stored value inside
the transaction of every write to an input. It writes only when the value changed:

| Write | Where |
|---|---|
| profile create / update (categories included; also privacy and completeness updates, which are harmless) | `TalentRepository.create` / `update` |
| media register (a one-per-slot supersede, B1's DIGITALS replace without `addToSlot`, an `addToSlot` add), delete, relabel (shotType), set intro, set showreel | `MediaRepository` |
| external credit add / delete | `TalentRepository.createExternalCredit` / `deleteExternalCredit` |
| a booking reaching COMPLETED | `BookingRepository.completeInTransaction` |

Nothing leaves COMPLETED, and the only project soft delete is for never-published drafts that have no
applications, so the On-Set credit count never drops.

Concurrency: `syncReadyTabs` locks the talent row (`FOR NO KEY UPDATE`, the same lock the media and block
code takes) before it reads. Whichever writer takes the lock last therefore reads every input the others
committed, and two writes that race on different inputs cannot leave a stale value. The lock order has two
consequences:

- **Booking completion now locks the talent row first, then the Application.** A block takes the talent row
  and then the Application. Taking them in the opposite order here could deadlock.
- **Media delete is one transaction.** It locks the talent row, soft-deletes the asset, promotes the oldest
  video when the deleted one was the showreel, and syncs readiness. `MediaRepository.softDelete` and
  `promoteOldestVideoToShowreel` were removed and replaced by `MediaRepository.remove`. The R2 clean-up and
  the completeness recompute still run after the commit, and only for the delete that won.

Set intro and set showreel re-read the target under the talent lock (B1). If the target is gone, they
throw 404 before the sync runs, and the whole transaction rolls back.

## Views

| Key | Owner (`GET /v1/talents/me`, owner reads of `/v1/talents/:id`, `/v1/public/talents/...`) | Producer / admin (CASTING) | Public / other talent | Search rows, saved-talent rows |
|---|---|---|---|---|
| `readiness` | live, the talent's tabs, tab order | absent | absent | — |
| `sectionsSavedAt` | known keys only | absent | absent | — |
| `tabReady` | absent | from `readyTabs`, the talent's tabs only | absent | from `readyTabs`, the talent's tabs only |

- The owner's `readiness` is computed live from the row, so it is always current. It adds one count query
  for the credits, `TalentService.ownerView`, which every owner endpoint (`POST`, `GET`, `PATCH /me`,
  `PATCH /me/privacy`) now returns.
- **PUBLIC gets no `tabReady`.** Readiness is a ranking signal for casting. It is not a public badge, and
  it is not in the contract's public column.
- Admins read the CASTING view, so they see `tabReady`, as they see everything else producers see.
- All new keys are `.optional()` in the shared schemas. The non-owner view is still built from the N-6
  allow-list, with `tabReady` added to the CASTING branch only.
- Saved-talent rows (B5) are built with `toTalentSearchRow`, so they carry `tabReady` with no change there.

## Effects

### Match score cap

In `scoreRoleForTalent`, after the gender cap: if `notReadyForRole(role.categories, talent.categories,
talent.readyTabs)`, the score is capped at `NOT_READY_MAX_PCT = MATCH_TIER_STRONG - 1`, which is one point
under Strong. It is the same as the gender cap, and the two do not stack. These roles are never capped:

- a role whose categories open no tab;
- a role that reaches none of the talent's tabs (the category facet already scores that);
- a talent who is ready for at least one of the tabs the role reaches.

`TalentMatchInput.readyTabs` is optional, and `undefined` means "unknown, never cap". That way, fixtures
from the parallel playing-age work still compile. The one place that builds match inputs, the discovery
service's `toMatchInput`, fills it from the stored column.

A MODEL-only talent can never be Modeling-ready, so a modeling role caps them until they pick a kind. This
is intended: the "which kind?" prompt asks them to.

### Producer search

`GET /v1/talents` with a `category` that maps to a tab lists talent who are ready for that tab first, and
then the rest. Each part keeps the usual order (`lastActiveAt` desc, `id` desc).

- Two group reads, one page: the ready group is keyset-resumed. If it runs out before the page is full, the
  page is filled from the top of the not-ready group (`TalentService.searchReadyFirst`). The group split is
  an AND-wrapped extra filter on the existing `where`, so the other filters are unchanged.
- The cursor in this order is `{id, sortValue: lastActiveAt ISO, readyTab, ready}`, so a page resumes in the
  right group at the right place even if that row's readiness changed in the meantime.
- **Cursor policy:** a cursor of the other order answers 400 `VALIDATION_FAILED` and is never
  reinterpreted. That covers a pre-B4 `{id}` cursor under a tab category, a ready-first cursor without one,
  and another tab's cursor. This is the discovery feed's rule for a cursor of another sort. A client that
  keeps an old cursor across the deploy gets one 400 and restarts from page one. It never gets a 500.
- With no category, or a category that opens no tab (CONTENT_CREATOR, VOICE_OVER), nothing changes: one read
  and today's `{id}` cursor.

### Not changed

Completeness is unchanged. Applying and inviting do not read readiness.

## Other decisions

- The credit count is `externalCredits + On-Set credits`. The On-Set condition is one shared `where`
  (`src/modules/credits/on-set-credit.ts`: COMPLETED, `completedAt` set, project not deleted), and the
  credits module now uses it too, so the two cannot drift apart.
- Readiness normalizes legacy categories first (DANCER → COMMERCIAL_TALENT and so on), as the views do. The
  categories backfill makes this moot.
- `readyTabs` holds only the ready tabs, not a per-item breakdown. Search, the cap and `tabReady` need nothing
  more, and the owner's checklist is computed live.

## Tests

- Unit: `src/shared/matching/readiness.spec.ts` (every item boundary: 2 vs 3 NATURAL, 3 vs 4 DIGITALS, each
  measurement missing, MODEL vs a specific kind, sections saved with `[]`, credits; tabs only for the
  talent's categories; `tabReadyOf`, `roleMatchedTabs`, `notReadyForRole`),
  `src/shared/matching/role-match.readiness.spec.ts` (the cap: capped, not when ready, never for a no-tab
  role, not when the talent lacks the role's tab, MODEL roles, together with the gender cap),
  `src/modules/talent/helpers/readiness.spec.ts` (row → inputs, lock before read, write only on change),
  `src/modules/talent/helpers/search-cursor.spec.ts`, `src/modules/talent/talent.service.readiness.spec.ts`
  (stamping, owner credit count, two-phase search), `src/modules/talent/talent.mapper.readiness.spec.ts`
  (views per audience), `src/modules/discovery/discovery.service.spec.ts` (the cap through the feed), and
  the media repository / service specs (one-transaction delete).
- Integration: `test/integration/profile-readiness.spec.ts`. It covers stamping on POST and PATCH, and
  checks that the stored readiness equals the live readiness after every write path (create, update,
  categories change, media register / delete / relabel / intro / showreel, credit add / delete, booking
  completion). With B1's rules it checks that 3 digitals plus an `addToSlot` add
  completes the digitals item, that an old-style DIGITALS register at 4 leaves Modeling as it was, and that
  a `null` or all-out-of-window write stamps its section. It also covers the views per audience, including the public routes, search ordering and
  paging across the ready / not-ready boundary (at a page edge and inside a page), the 400 for a cursor of
  the other order, the discover cap, apply and invite for a not-ready talent, and the migration backfill.
