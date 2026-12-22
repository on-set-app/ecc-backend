# UX phase — B10: the design's five talent types

The new design offers five talent types. The stored values are kept as they are: every rule that reads, matches or filters a type folds the stored value into one of the five.

| Stored value                                                             | Reads as                         |
| ------------------------------------------------------------------------ | -------------------------------- |
| `ACTOR`                                                                  | Actor                            |
| `EXTRA`                                                                  | Actor (on talents and on roles)  |
| `COMMERCIAL_TALENT`                                                      | Commercial Talent                |
| `MODEL`, `FASHION_MODEL`, `BEAUTY_MODEL`, `FITNESS_MODEL`, `PARTS_MODEL` | Model, with the kind as a detail |
| `CONTENT_CREATOR`                                                        | Content Creator                  |
| `VOICE_OVER`                                                             | Voice Talent                     |

**Compatibility:**

- **Database:** no stored value is rewritten, and there is no migration.
- **API:** no request or response key is added, removed or renamed. `categories` and role `category` / `categories` are returned as stored.
- **Older builds:** builds that know the nine (TestFlight 21.1) still send and read them, `EXTRA` and `MODEL` included.

## Shared helpers (`src/shared/enums`)

| Helper                                                | What it gives                                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `DESIGN_TALENT_TYPES`                                 | The five, in picker order: `ACTOR`, `COMMERCIAL_TALENT`, `MODEL`, `CONTENT_CREATOR`, `VOICE_OVER` |
| `DESIGN_TALENT_TYPE_OF` / `designTalentTypeOf(value)` | The five-type reading of one stored value; undefined for a legacy value                           |
| `designTalentTypes(categories)`                       | A stored list folded into the five: deduped, in picker order                                      |
| `modelingKindsOf(categories)`                         | The modeling kinds held, which are the detail shown with Model                                    |
| `keepStoredExtra(stored, next)`                       | A talent's categories write with a stored `EXTRA` kept; see Writes                                |

## Matching and filters (`src/shared/matching/categories-match.ts`)

The one category rule now reads: **two values match when they read as the same one of the five.**

- Every modeling value matches every other one, because the kind is a detail and not a gate.
- `EXTRA` and `ACTOR` match each other, both ways.
- Every other type matches only itself.
- A legacy value matches only itself.

`matchingCategories` gives the database filter the same set:

- `ACTOR` gives `ACTOR` and `EXTRA`;
- any modeling value gives all five modeling values.

So every place that uses the rule follows it:

- match scores;
- the talent's discover feed filter (`category`);
- producer talent search (`category`);
- `ROLE_MATCHED` on project approval;
- the readiness tabs a role reaches;
- saved-search counts.

**Behaviour changes, by design:**

| Case                              | Before                                         | Now                                        |
| --------------------------------- | ---------------------------------------------- | ------------------------------------------ |
| A role for one modeling kind      | Reached that kind and talents still on `MODEL` | Reaches every modeling talent              |
| A kind filter from an older build | Found that kind and `MODEL`                    | Finds every modeling value                 |
| An `EXTRA` role                   | Reached only `EXTRA` talents                   | Also reaches `ACTOR` talents               |
| An `ACTOR` role or filter         | Found only `ACTOR` talents                     | Also finds talents still stored as `EXTRA` |

## Writes

`POST` / `PATCH /v1/talents/me` take `categories` as before: the nine, `MODEL` and the legacy values.

**What a build that shows the five sends:**

- the five, with `MODEL` replaced by the chosen kinds when there are any;
- plain `MODEL` when no kind is chosen.

**A stored `EXTRA` the writer could not see:** a `PATCH` whose `categories` keep `ACTOR` but leave out `EXTRA` keeps the stored `EXTRA`. That way the old answer stays, unseen, and can come back.

- A write without `ACTOR` drops it along with Actor.
- A write that names `EXTRA` is stored as sent.
- **Known side effect:** a build that knows the nine and unticks only Extra keeps it stored. Matching is unchanged by that, since `EXTRA` reads as Actor.

**Roles:** `category` / `categories` take the same values as before.

- A role edited from a build that shows the five carries the value it sends.
- An `EXTRA` role re-saved as `ACTOR` becomes `ACTOR`. Nothing else changes for it, because the two match the same talents.

## For the app (mobile #84)

**Reading:**

- Keep reading `categories` (talent) and `category` / `categories` (role).
- Show `designTalentTypes(categories)`.
- Show `modelingKindsOf(categories)` as Model's detail.
- Never show `EXTRA`.

**Writing:**

- Talent `categories`: the five. Replace `MODEL` with the chosen kinds when there are any; send `MODEL` alone when none is chosen. Send back the kinds you read unless the talent changes them.
- Role `category`: one of the five. A modeling kind may be sent instead of `MODEL` as a detail; it matches every modeling talent either way.
- Filters (`category` on the discover feed and on talent search): one of the five.

**MODEL:** accepted from the app, meaning "Model, no kind said". The owner's `pendingPrompts` still offer `MODELING_KIND` for a talent on plain `MODEL`; the app may show it as asking for the optional detail, or dismiss it.

**Shared files to mirror:**

- `src/shared/enums/index.ts`, for the helpers;
- the app's port of the matching rule (`src/shared/taxonomy/category-match.ts`), which takes the rule above.

## Tests

- **`src/shared/enums/categories.spec.ts`:** the five, the readings, folding, the kinds, `keepStoredExtra`.
- **`src/shared/matching/*.spec.ts`:** the rule both ways for every pair, the filter set, scores, the tabs a role reaches.
- **`role-match.listener.spec.ts`** and **`discovery.repository.spec.ts`:** fan-out and the feed filter set.
- **`talent.service.spec.ts`:** a stored Extra kept, dropped, or stored as sent.
- **`test/integration/talent-types.spec.ts`:**
  - the feed, search and `ROLE_MATCHED` by the five-type reading;
  - saved-search counts;
  - Extra kept through a five-type write;
  - the nine still accepted.
