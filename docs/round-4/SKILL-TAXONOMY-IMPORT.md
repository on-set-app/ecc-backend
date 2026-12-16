# Skills content import (round 4 set 3, B2)

How the 12-group skills taxonomy (or any later full rewrite of it) gets into the database: a content
file in the repo, a generator, and an idempotent migration that the migrate job runs on deploy. The
admin panel stays the tool for small edits; use this for a whole new taxonomy.

## 1. Write the content file

Put it at `prisma/skill-taxonomy-imports/<migration>.json`. The file name is the migration folder it
generates, so it starts with a 14-digit timestamp later than every folder in `prisma/migrations/`,
e.g. `prisma/skill-taxonomy-imports/20261220120000_r4s3_skill_taxonomy.json`. The generator refuses a
name that sorts before `20261216120000_r4s3_skill_level_scales`, which adds the new scales' enum values.

The file is the **whole** taxonomy, in display order. Anything already in the database that the file
leaves out gets archived (see section 3).

```json
{
  "groups": [
    {
      "slug": "drive",
      "icon": "car",
      "name": { "ar": "السواقة", "en": "Driving" },
      "audience": "ADULTS",
      "sections": [
        {
          "id": "sks_drive_0",
          "title": null,
          "levels": "LICENCE",
          "skills": [
            { "value": "سيارة مانيوال", "label": { "ar": "عربية", "en": "Car" } },
            { "value": "موتوسيكل", "label": { "ar": "موتوسيكل", "en": "Motorcycle" }, "warn": false }
          ]
        }
      ]
    }
  ],
  "rewrites": [{ "from": "سيارة أوتوماتيك", "to": "سيارة مانيوال" }]
}
```

| Field | Rules |
|---|---|
| group `slug` | **Stable key.** Lower-case ascii words joined by `-`. Keep today's slugs (`perform`, `talk`, `move`, `sport`, `music`, `drive`, `work`, `school`) wherever a group survives. |
| group `icon` | One of `SKILL_GROUP_ICON_OPTIONS` (`src/shared/taxonomy/skill-taxonomy.ts`). A new icon goes into that list first, and mobile adds its Android mapping. |
| group `audience` | `ALL` (default), `ADULTS` or `KIDS`. |
| section `id` | **Stable key.** Letters, digits, `_`, `-`. Keep today's `sks_<slug>_<n>` where a section survives; a new one can be anything unique, e.g. `sks_background_trades`. |
| section `title` | `null` (default, untitled) or `{ ar, en }`. |
| section `levels` | `null` (default), `LANG`, `PRO`, `BACKGROUND` or `LICENCE`. |
| skill `value` | **Stable key**: what talents and roles store. A surviving skill keeps its value exactly, character for character; only its label may change. A new skill's value is normally its Arabic label. |
| skill flags | `warn`, `hideForKids`, `archived`: all default `false`. |
| labels | `{ ar, en }`, 1–60 characters each. Arabic is Egyptian colloquial (mobile `docs/i18n/ar-eg-style.md`). |
| `rewrites` | Merged skills: `from` (an old stored value) becomes `to`, a skill the file still offers. `from` must not be offered by the file. Optional. |

The generator refuses the file, issue by issue, when keys repeat (slug, section id, value), two
offered skills share a label, two groups share a name, or a rewrite doesn't fit the rules above.

## 2. Generate the migration

```sh
pnpm data:skill-taxonomy-import-sql            # writes prisma/migrations/<migration>/migration.sql
pnpm data:skill-taxonomy-import-sql --check    # exit 1 when a generated file is stale
```

It prints the counts (groups, sections per scale, skills, archived, the rewrite table). A unit test
fails when a committed migration doesn't match its content file. Never edit the SQL by hand, and
regenerate only before the migration ships. Once it has run in production the content file is
history: make later changes in the admin, or with a new content file.

## 3. What the migration does

One DO block, so it runs as one statement in one transaction:

1. Upserts groups by `slug`, sections by `id` and skills by `value`: labels, flags, order, level scale
   and parent all come from the file. New nodes get `skg_<slug>` / `sk_<hash of value>` ids; existing
   ones keep theirs.
2. Archives (never deletes) the groups and skills the file leaves out. A skill stays in its old section
   with its label, so stored picks still render. A section the file leaves out is deleted once it is
   empty; otherwise it stays, holding its archived skills, after the file's sections.
3. Applies `rewrites` to `TalentProfile.skills`, `TalentProfile.skillsDetailed`, `Role.requiredSkills`
   and `Role.preferredSkills`:
   - duplicates collapse, and the first position wins;
   - a merged pick keeps the first level any of its parts had;
   - a role keeps a skill in required over preferred.
4. Clears stored levels that are not on their skill's section scale (the admin's rule). Picks of values
   outside the taxonomy are left alone.
5. Re-scores live applications (`SUBMITTED`, `SHORTLISTED`) of rewritten talents and roles.
6. Bumps `SkillTaxonomyMeta.revision` once, only if the tree changed, so phones refresh by ETag.

Running it again changes nothing. The migrate job log gets one `NOTICE` line with the database-side
counts: nodes upserted and archived, sections deleted, talents and roles rewritten, levels cleared and
applications re-scored.

## 4. Review checklist for the content PR

- The counts and the rewrite table in the migration header match the owner's notes.
- Every surviving skill keeps its old `value`. Search the diff for values that disappear without a
  rewrite: those skills get archived, which is right only for a dropped skill.
- Every Arabic label is reviewed (PLAN B2), and the slugs and section ids above are kept.
- New icons are in `SKILL_GROUP_ICON_OPTIONS`, and mobile has their Android mapping.
- Do a dry run on a scratch copy of the database (`psql -f prisma/migrations/<migration>/migration.sql`).
  Read the `NOTICE` counts, then run the file a second time: every count is 0 and the revision stays
  put. `test/integration/skill-taxonomy-import.spec.ts` does the same with a fixture.
- The PR states, per contract §2.6: group slugs; total and archived counts of groups, sections and
  skills; the rewrite table; and how many stored levels were cleared (from the `NOTICE` line).
