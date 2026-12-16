# Project type content import (round 4 set 3)

How the real project type list (contract §3: 8 groups, 51 types), or any later full rewrite of it,
gets into the database: a content file in the repo, a generator, and an idempotent migration that the
migrate job runs on deploy. The admin panel stays the tool for small edits. Use this for a whole new
list.

Migration `20261216110000_project_types` only seeds the provisional list: the 8 old `ProjectType`
values as types of one group (`general`), with the identity map. It is generated from a frozen copy of
that list (`src/modules/project-type-taxonomy/seed/provisional-project-types.ts`), so later content
never changes it.

## 1. Write the content file

Put it at `prisma/project-type-imports/<migration>.json`. The file name is the migration folder it
generates, so it starts with a 14-digit timestamp later than every folder in `prisma/migrations/`,
e.g. `prisma/project-type-imports/20261220130000_r4s3_project_types.json`. The generator refuses a
name that sorts before `20261216110000_project_types`.

The file is the **whole** list, in display order, plus the map from each old value to its new key.
Anything already in the database that the file leaves out gets archived (section 3).

```json
{
  "groups": [
    {
      "slug": "film",
      "name": { "ar": "سينما", "en": "Film" },
      "types": [
        { "key": "FEATURE_FILM", "label": { "ar": "فيلم روائي طويل", "en": "Feature film" }, "legacyType": "FILM" },
        { "key": "SHORT_FILM", "label": { "ar": "فيلم قصير", "en": "Short film" }, "legacyType": "SHORT_FILM" }
      ]
    }
  ],
  "legacyMap": {
    "FILM": "FEATURE_FILM", "TV": "TV_SERIES", "COMMERCIAL": "COMMERCIAL", "SOCIAL": "SOCIAL_MEDIA",
    "EVENT": "LIVE_EVENT", "MUSIC_VIDEO": "MUSIC_VIDEO", "WEB": "WEB", "SHORT_FILM": "SHORT_FILM"
  }
}
```

`test/fixtures/project-type-import.fixture.json` is a complete example.

| Field | Rules |
|---|---|
| group `slug` | **Stable key.** Lower-case ascii words joined by `-`, at most 64 characters. Keep `general` if that group survives. |
| type `key` | **Stable key**: what `Project.typeKey` stores. UPPER_SNAKE, at most 64 characters. Keep every existing key that survives, including keys the admin created (look them up first, section 5). |
| type `legacyType` | One of the 8 old values: the closest one, which set-2 builds read. |
| `archived` | Groups and types, default `false`. |
| labels | `{ ar, en }`, the admin rules: trimmed, 1–60 characters each. Arabic is Egyptian colloquial. |
| `legacyMap` | All 8 old values. Each names a live type in the file whose `legacyType` is that value, so a set-2 build reads back the type it wrote (contract §3.4). |

The generator refuses the file, issue by issue, when a slug or key repeats, two live groups share a
name, two live types share a label (in either language, after normalizing), or the map breaks its rule.

## 2. Generate the migration

```sh
pnpm data:project-type-import-sql            # writes prisma/migrations/<migration>/migration.sql
pnpm data:project-type-import-sql --check    # exit 1 when a generated file is stale or edited
```

It prints the counts, the old value → key table and each file's sha256. Never edit the SQL by hand.

In the same PR, replace `PROJECT_TYPE_TAXONOMY_SEED` and `LEGACY_PROJECT_TYPE_MAP` in
`src/shared/taxonomy/project-type-seed.ts` with the file's content (mobile bundles the seed). The unit
test `project-type-import-sql.spec.ts` fails until they equal the latest import:
`projectTypeSeedFromImport` gives the expected seed, with `ptg_<slug>` / `pt_<lower key>` ids.

**Shipped imports are frozen.** `SHIPPED_PROJECT_TYPE_MIGRATIONS` in
`src/modules/project-type-taxonomy/project-type-shipped-migrations.ts` lists each generated project
type migration that has run in production, with the sha256 of its `migration.sql`. Prisma refuses an
applied migration whose file changed, so a listed migration is never regenerated: the generators and
the unit tests only check that its hash still matches (`frozen`), and report `edited` if it doesn't.
An unlisted one must match its generator (`fresh`) or the unit test fails (`stale`). Once a
migration reaches production, add it to the list in the next PR. The base migration goes in too,
under `20261216110000_project_types`. After that, its content file is history: make later changes in
the admin, or with a new content file.

## 3. What the migration does

One DO block, so it runs as one statement in one transaction. It first locks the revision row (as
admin writes do), then the `Project` table, which queues producers' writes behind it for the few
milliseconds it runs.

1. Upserts groups by `slug` and types by `key`: labels, `legacyType`, group, order and `archived`
   come from the file. New nodes get `ptg_<slug>` / `pt_<lower key>` ids; existing ones, including
   the admin's, keep theirs.
2. Archives (never deletes) the groups and types the file leaves out. A type stays in its group, with
   its label, after the file's types, so stored keys still render.
3. For each old value whose key changed (`map[value]` is not the key it maps to today):
   - its projects that still have the old key move to the new key. `type` stays, since the new key
     stands for the same value. Projects on any other key, such as a finer key the producer picked,
     keep it;
   - approved snapshots of those projects record the new key, so a re-review shows no change the
     producer didn't make;
   - saved searches with that key as `projectTypeKey` follow;
   - `project_type_legacy_key()`, the map that the sync trigger applies to set-2 writes, is replaced.

   Approved snapshots from before keys existed (no `typeKey`) get the new map's key for their
   `type` written in, whether or not it changed, so they no longer depend on the app's copy of the map.
4. Projects on a key whose `legacyType` the file changed get it as `type`. Their snapshots keep the
   old `type`: the re-review compares keys, and the key didn't change.
5. Bumps `ProjectTypeTaxonomyMeta.revision` once, only if the list changed, so phones refresh by ETag.

`Project.updatedAt` and `SavedSearch.updatedAt` are left alone. Nobody edited those rows.

Running it again changes nothing and bumps nothing. The migrate job log gets one `NOTICE` line: groups
and types upserted and left out, old values remapped, projects re-keyed and retyped, snapshots and
saved searches rewritten, and whether the revision moved.

Not rewritten: a saved search's `projectTypeGroup` (a slug the file is expected to keep) and its legacy
`projectType` filter, which the search maps at query time.

## 4. Deploy

Merging to `main` deploys. The migrate job runs first, and the old revision keeps serving until the new
one passes its health gate. The import adds no enum values and changes no columns, so both revisions
read the result. The old revision's in-memory list refreshes when it sees the new revision number.

## 5. Review checklist for the content PR

- Before writing the file, list what the database has, so the file keeps the keys and slugs the
  admin made: `SELECT g."slug", e."key", e."labelEn", e."legacyType", e."archivedAt" IS NOT NULL FROM
  "ProjectTypeEntry" e JOIN "ProjectTypeGroup" g ON g."id" = e."groupId" ORDER BY g."position",
  e."position";`
- The counts and the old value → key table in the migration header match the owner's notes.
- Projects per old value, before and after (read-only):
  `SELECT "type", "typeKey", count(*) FROM "Project" GROUP BY 1, 2 ORDER BY 1;`
- `PROJECT_TYPE_TAXONOMY_SEED` and `LEGACY_PROJECT_TYPE_MAP` equal the file (the unit test checks).
- `SHIPPED_PROJECT_TYPE_MIGRATIONS` lists every project type migration already on `main`.
- Do a dry run on a scratch copy of the database (`psql -f prisma/migrations/<migration>/migration.sql`).
  Read the `NOTICE` counts, then run the file a second time: every count is 0 and the revision stays
  put. `test/integration/project-type-import.spec.ts` does the same with the fixture.
