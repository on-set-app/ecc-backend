# Round 4 set 3 — backend ↔ mobile contract

Written by the mobile session on 2026-12-16 from PLAN.md §1 decisions 3–7 and §2 A2, B1, B2, B3, D.
The backend and mobile sessions can't see each other's code, so they meet here. Implement exactly
this. If one side finds a point can't work, it says so in its PR description and **does not invent
a different shape**; the owner reconciles. Copy this file unchanged into `ecc-backend`
`docs/round-4/`.

The mobile session cannot read the backend repo. Current shapes below are taken from the mobile
hand-ports in `src/shared/**` and the clients in `src/lib/*-client.ts`. Where a hand-port is stale,
the backend says so in its PR. The backend owns the shared types: where this file says **"backend
names it; mobile follows"**, the backend picks the final name, lists it in its PR, and mobile
follows.

> **Changed after copying (2026-12-16, owner):** the block reasons in §4.1 and the report mapping in §4.3.
> Everything else is the mobile draft byte for byte (ecc-mobile PR #26, 2f892c3).

Error envelope and conventions are as in `SET1-CONTRACT.md` (`code` + `params`). `VALIDATION_FAILED`
is 400, as today. Everything is additive: set-2 builds (TestFlight 17.1) keep working against a
set-3 server.

Five parts, each its own PR or all together; the backend decides:
1. **B1** talent types → 9.
2. **B2** skills → 12 groups.
3. **B3** project types → admin-managed, plus producer account types on the same mechanism.
4. **D** blocking with a reason.
5. **A2** producer sign-up extras.

## Rules for every part
- **Deploy order.** The backend deploys set 3 before the round-4 TestFlight build (owner rule: one
  build, once every round-4 item is final). Mobile still degrades on an older server, as each part
  says.
- **Old builds.** A set-2 build never sends a value from this contract. Every response field it
  reads keeps its type and meaning. New fields are added next to old ones, never in their place.
- **Referral code (separate session).** Another session adds a required `referralCode` to talent
  sign-up. Nothing here adds a field named `referralCode` or touches the `signup` block of
  `POST /v1/auth/otp/verify`. The only talent sign-up change here is in `CreateTalentProfileInput`
  (B1: new `categories` values and a higher raw cap), which is additive. If both land in the same
  DTO, they merge without a rename.
- **Revisioned lists** (skills today; project types and producer account types new) all work the
  same way, which is the `GET /v1/taxonomy/skills` pattern:
  - public, anonymous `GET`;
  - the body has `revision` (integer; bumped by every admin change and every import);
  - the response carries `ETag: "<list>-r<revision>"`, and `If-None-Match` gets a `304`;
  - the same `Cache-Control` the skills read sends today (the backend states it in the PR);
  - archived nodes stay in the public read, flagged, so a stored key still renders;
  - admin mutations answer with the full fresh view, archived nodes included;
  - mobile bundles a revision-0 seed, persists the last copy with its ETag, never applies a lower
    revision than it holds, and parses tolerantly (an unknown enum value degrades, it doesn't drop
    the payload).

---

## Part 1 — B1: talent types → 9

### 1.1 Values
`TalentCategoryValues` (what the API emits) becomes ten values: the nine types plus `MODEL`, which
stays as a transitional value.

| Type (EN) | Wire value | Status |
|---|---|---|
| Actor | `ACTOR` | exists |
| Commercial Talent | `COMMERCIAL_TALENT` | exists |
| Fashion/Editorial Modeling | `FASHION_MODEL` | new (`ADD VALUE`) |
| Beauty Modeling | `BEAUTY_MODEL` | new |
| Fitness/Sports Modeling | `FITNESS_MODEL` | new |
| Parts Modeling | `PARTS_MODEL` | new |
| Content creator/UGC | `CONTENT_CREATOR` | exists |
| Voice acting | `VOICE_OVER` | un-retired (DB value exists) |
| Extra | `EXTRA` | exists |
| *(modeling, kind not chosen yet)* | `MODEL` | exists; transitional, not offered in new pickers |

New wire values: backend names them; mobile follows. `VOICE_OVER` keeps its wire value, and only
its label changes to "Voice acting".

Shared constants (backend names them; mobile follows):
```ts
TalentCategoryValues = ['ACTOR','COMMERCIAL_TALENT','FASHION_MODEL','BEAUTY_MODEL','FITNESS_MODEL',
  'PARTS_MODEL','CONTENT_CREATOR','VOICE_OVER','EXTRA','MODEL'] as const;
PICKABLE_TALENT_CATEGORIES   // the nine, in picker order (everything above except MODEL)
MODELING_TALENT_CATEGORIES = ['FASHION_MODEL','BEAUTY_MODEL','FITNESS_MODEL','PARTS_MODEL'] as const;
ANY_MODELING_CATEGORY = 'MODEL';
LegacyTalentCategoryValues = ['DANCER','SINGER','PRESENTER','PROMOTER'];   // VOICE_OVER removed
LEGACY_TALENT_CATEGORY_MAP   // VOICE_OVER entry removed; the other four unchanged
```
- `TalentCategoryField` (input) now keeps `VOICE_OVER` as `VOICE_OVER`. It no longer coerces it to
  `ACTOR`.
- `MODEL` is still accepted on every input, because set-2 builds offer it. It is stored as `MODEL`.
- `CreateTalentProfileInput.categories` gets a raw cap of `.max(12)` (was 6), still `.min(1)`, and
  `normalizeTalentCategories` runs as today. Canonical result ≤ `TalentCategoryValues.length`.
- Inputs that change: `CreateTalentProfileInput`, `UpdateTalentProfileInput`, role create/update
  (`category`, `categories`), `DiscoverRolesQuery.category`, `TalentSearchQuery.category`,
  `SavedSearchFilters.category`. Views that change (enum widened, same field): `TalentPublicView`,
  `TalentSearchRow`, `RoleView`, `DiscoverRoleView`, invitation views.

### 1.2 Matching: `MODEL` means "any modeling type"
One rule, used everywhere a category is matched (discover feed, talent search, `ROLE_MATCHED`,
saved-search alerts, match ranking):
- A role or filter carrying `MODEL` matches a talent with `MODEL` or any of the
  `MODELING_TALENT_CATEGORIES`.
- A role or filter carrying a specific modeling type matches a talent with that type, or with
  `MODEL` (a talent who hasn't answered the prompt yet keeps matching).
- No data migration for roles or saved searches: rows with `MODEL` keep it and mean "any modeling
  type". Mobile shows `MODEL` as "Modeling (any type)" on roles and saved searches, and the new role
  builder doesn't offer it for new picks.
- The backend puts this rule in one shared helper (e.g. `categoriesMatch(roleCats, talentCats)`),
  and mobile ports it for its match hints.

### 1.3 One-time prompts (decision 5)
Owner-only field on `GET/PATCH /v1/talents/me` (`TalentPublicView`, owner part):
```ts
TalentPromptValues = ['MODELING_KIND', 'VOICE_ACTING_BACK'] as const;   // backend names it; mobile follows
pendingPrompts: z.array(z.enum(TalentPromptValues))   // mobile ports it as .optional()
```
- `MODELING_KIND` is pending while the talent's categories contain `MODEL` and they haven't dismissed
  it. The talent answers by `PATCH /v1/talents/me` with `categories` where `MODEL` is replaced by one
  or more modeling types. The prompt then clears by itself.
- `VOICE_ACTING_BACK` is pending for talents the migration flags: at migration time their `skills`
  or `skillsDetailed` held an archived voice skill (`تعليق صوتي`, `دبلجة`, or the values the B2
  import uses for them). It stays pending while they don't have `VOICE_OVER` and haven't dismissed
  it. Accepting = `PATCH` adding `VOICE_OVER`; the prompt clears.
- Dismiss ("Not now"): `POST /v1/talents/me/prompts/:prompt/dismiss` → `204`, idempotent. Unknown
  `:prompt` → `400 VALIDATION_FAILED`. Dismissal is stored server-side, so the prompt is one-time
  across devices. Path: backend names it; mobile follows.
- No push and no bell row for either prompt; the app shows them in-app.
- The flag set is computed by the migration that un-archives the voice skills (B2), in the same
  deploy. The backend states in its PR how many talents were flagged for each prompt.

### 1.4 Compatibility
- **Set-2 build on a set-3 server.** It shows an unknown category by its wire value
  (`categoryLabel` falls back to the raw value). A set-2 build that re-saves a profile may drop
  values it doesn't know. That risk is accepted (one TestFlight build).
- **New build on an old server.** `pendingPrompts` missing from `GET /v1/talents/me` means a
  pre-set-3 server. Mobile then offers the old five types and shows no prompts.
- No audio uploads: `MediaKindValues` stays `['IMAGE','VIDEO']`.

### 1.5 Backend states in its PR
- The final new enum values and their order.
- Prompt flag counts (§1.3).
- That the round-3 `VOICE_OVER → ACTOR` remap is not reversed (nothing recorded who had it).

---

## Part 2 — B2: skills → 12 groups (~415)

### 2.1 Endpoint (unchanged path)
`GET /v1/taxonomy/skills` → `SkillTaxonomyView`, with `ETag: "skills-r<revision>"`. The import is
idempotent, runs through the migrate job and bumps `revision` once, so phones refresh by ETag.

### 2.2 Shape changes (additive)
```ts
SkillLevelScaleValues = ['LANG', 'PRO', 'BACKGROUND', 'LICENCE'] as const;   // backend names the new two; mobile follows

SkillTaxonomyView = {
  revision: number,
  groups: SkillGroupView[],                       // unchanged shape
  levelScales: Array<{                            // NEW; mobile ports it as .optional()
    key: SkillLevelScale,
    levels: Array<{ value: string, label: { ar: string, en: string } }>,   // lowest → highest
  }>,
}
```
- `levelScales` lists all four scales, `LANG` and `PRO` included, so labels become data. Mobile
  reads labels from it and falls back to its bundled `SKILL_LEVELS` for `LANG`/`PRO` when it's
  missing.
- Stored `level` = the level's `value`. That is permanent, and for `LANG`/`PRO` it is today's Arabic
  string. New scales:
  - `BACKGROUND`: Familiar / Worked in it / Qualified;
  - `LICENCE`: Learner / Licensed / Professional.

  Their Arabic `value`s are set once by the import. The backend names them, and the Arabic follows
  `docs/i18n/ar-eg-style.md`.
- The server validates every `level` against its section's scale (unchanged rule).
- `SkillPick.level` on input becomes `.nullable().optional()`:
  - `null` clears a stored level.
  - Absent keeps the stored level, but **only for picks in `BACKGROUND`/`LICENCE` sections**. A
    set-2 build drops levels on scales it doesn't know, and this stops it wiping them on save.
  - For `LANG`/`PRO`, absent means no level (today's behaviour).
- Group icons stay inside `SKILL_GROUP_ICON_OPTIONS`. If the 12 groups need a new icon, the backend
  adds it to the list and names it in the PR, and mobile adds its Android mapping. Set-2 builds draw
  nothing for an unknown icon (already tolerant).

### 2.3 Structure rules (decision 6)
- **Professional background** is its own group, every section on `BACKGROUND`, audience `ADULTS`.
- **Languages**: the foreign-languages section keeps `LANG`.
- **Accents**: a separate section, with `levels: null` by default (see open questions). Arabic
  dialects stay in the `dialects` field (`DialectValues`) and are not repeated as accent skills.
- **Driving**: every section on `LICENCE`. Driving had no scale before, so no stored levels change.
- **Voice acting**: a section using the un-archived values `تعليق صوتي` and `دبلجة` (archived → false),
  plus the new voice skills.

### 2.4 Migration rules
- A skill that survives keeps its stored `value`, and only its label may change.
- A skill that is dropped is **archived**, never deleted, so stored picks still render.
- Where two old skills merge into one, the migration rewrites the old `value` to the surviving one on
  talents (`skills`, `skillsDetailed`) and roles (`requiredSkills`, `preferredSkills`) in the same
  transaction.
- A skill moved into a section with a different scale loses levels that aren't on the new scale
  (today's admin rule).
- Caps are unchanged: talent `skills` ≤ 30, `skillsDetailed` ≤ 40, role skills ≤ 20 each. If the
  backend changes any, it says so in the PR.

### 2.5 Compatibility
- Set-2 builds parse tolerantly (`TolerantSkillTaxonomyView`):
  - `BACKGROUND`/`LICENCE` sections degrade to "no level";
  - `levelScales` is ignored;
  - §2.2 keeps their stored levels safe.
- New build on an old server: `levelScales` is absent, so mobile uses its bundled labels. No
  `BACKGROUND`/`LICENCE` sections exist there.

### 2.6 Backend states in its PR
- Group slugs, keeping today's slugs (`perform`, `talk`, `move`, `sport`, `music`, `drive`, `work`,
  `school`) where a group survives.
- Counts: groups, sections and skills, both total and archived.
- The value-rewrite table (§2.4) and how many stored levels were cleared.
- The new level `value`s.

---

## Part 3 — B3: project types → 8 groups / 51 types, and producer account types

### 3.1 Project types: public read
`GET /v1/taxonomy/project-types`, `ETag: "project-types-r<revision>"`. Path: backend names it;
mobile follows.
```ts
ProjectTypeTaxonomyView = {
  revision: number,
  groups: Array<{
    id: string,
    slug: string,                              // permanent
    name: { ar: string, en: string },
    archived: boolean,
    types: Array<{
      id: string,
      key: string,                             // permanent stored key, e.g. 'FEATURE_FILM'
      label: { ar: string, en: string },
      archived: boolean,
      legacyType: ProjectType,                 // closest of the 8 old enum values (§3.4)
    }>,
  }>,
}
```
- Keys are UPPER_SNAKE and generated from the EN label when the type is created. They never change;
  admins edit labels only.
- The backend ships `PROJECT_TYPE_TAXONOMY_SEED` (revision 0 = the initial 51) in
  `src/shared/taxonomy/`, and mobile bundles it as its first-launch/offline copy, like
  `SKILL_TAXONOMY_SEED`.

### 3.2 Project types: admin (`/v1/admin/project-types/**`, mirrors the skills admin)
```
GET   /v1/admin/project-types                                 → ProjectTypeTaxonomyView
GET   /v1/admin/project-types/usage                           → { byTypeId: Record<id, { projects, savedSearches, credits }> }
POST  /v1/admin/project-types/groups                          { name: {ar,en} }
PATCH /v1/admin/project-types/groups/:groupId                 { name?, archived? }
PUT   /v1/admin/project-types/groups-order                    { ids }
POST  /v1/admin/project-types/groups/:groupId/types           { label: {ar,en}, legacyType }
PATCH /v1/admin/project-types/types/:typeId                   { label?, archived?, groupId?, legacyType? }
PUT   /v1/admin/project-types/groups/:groupId/types-order     { ids }
```
- **No DELETE**: archive instead (decision 3).
- Labels follow the skills rules: trimmed, 1..60 characters, AR and EN both required.
- Errors:
  - `404 NOT_FOUND`;
  - `409 PROJECT_TYPE_DUPLICATE` (`params.existingTypeId`);
  - `409 PROJECT_TYPE_STALE_ORDER`;
  - `400 VALIDATION_FAILED`.

  Codes: backend names them; mobile follows (mobile doesn't use them; the admin repo does).

### 3.3 `Project.type` → key
DB: the `ProjectType` enum column is replaced by a type key. The storage shape is the backend's call.

Wire, following the same "deprecated scalar kept for shipped clients" pattern as `category`:
```ts
// Views: ProjectView, DiscoverRoleProject, CreditView, ProductionView
type: z.enum(ProjectTypeValues)      // KEPT; = the key's legacyType, for set-2 builds
typeKey: z.string()                  // NEW (CreditView/ProductionView: projectTypeKey); mobile ports it optional

// Inputs: create project / update project
typeKey?: string                     // NEW, preferred
type?: ProjectType                   // KEPT for set-2 builds; maps to LEGACY_PROJECT_TYPE_MAP[type]
// create: exactly one of typeKey | type is required, otherwise 400 VALIDATION_FAILED
```
- `typeKey` must exist and not be archived on create, or when it changes on update. Otherwise
  `400 PROJECT_TYPE_INVALID`, `params: { typeKey, archived: boolean }`. A project whose type was
  archived later stays editable when `typeKey` isn't sent.
- **Set-2 build editing a project.** If an update sends legacy `type` equal to the current key's
  `legacyType`, it's a no-op: it never overwrites the finer key. A different legacy `type` sets
  `LEGACY_PROJECT_TYPE_MAP[type]`.
- If both `typeKey` and `type` are sent, `typeKey` wins.

### 3.4 Old → new mapping
`LEGACY_PROJECT_TYPE_MAP: Record<ProjectType, string>` covers the 8 old values (`FILM`, `TV`,
`COMMERCIAL`, `SOCIAL`, `EVENT`, `MUSIC_VIDEO`, `WEB`, `SHORT_FILM`), each mapped to its closest new
key. It is exported from shared, and the table goes in the PR.
- Existing projects migrate by that map.
- Invariant: for every old value `t`, the mapped type's `legacyType === t`, so a set-2 build reads
  back the type it wrote.

### 3.5 Discovery and saved-search filters
```ts
DiscoverRolesQuery += {
  projectTypeKey?: string,       // one type
  projectTypeGroup?: string,     // a group slug: any type in the group
}
// projectType (legacy) stays: matches every project whose key's legacyType equals it.
// At most one of projectType | projectTypeKey | projectTypeGroup → else 400 VALIDATION_FAILED.
SavedSearchFilters = pick(... existing ..., projectTypeKey, projectTypeGroup).strict()
```
- An unknown key or slug in a filter matches nothing (no error), so a stale phone never gets
  locked out.
- Archived types and groups still filter.
- Stored saved searches with a legacy `projectType` are left as they are and keep its meaning.
- Mobile shows a grouped picker in the project wizard and the filter sheet, built from the cached
  list without archived nodes.

### 3.6 Producer account types (decision 3, same mechanism)
The groups are a **fixed code list**, because they decide `entityType`. The types are admin-managed.
```ts
ProducerAccountGroupValues = ['AGENCY','PRODUCTION_COMPANY','INDEPENDENT','BRAND'] as const;  // backend names it; mobile follows

GET /v1/taxonomy/producer-account-types     ETag: "producer-account-types-r<revision>"
ProducerAccountTypeTaxonomyView = {
  revision: number,
  groups: Array<{                              // always all four, in display order
    group: ProducerAccountGroup,
    name: { ar: string, en: string },
    entityType: ProducerEntityType,            // INDEPENDENT → INDIVIDUAL, others → COMPANY (§5.2)
    types: Array<{ id, key, label: {ar,en}, archived: boolean }>,
  }>,
}
```
- Admin (`/v1/admin/producer-account-types/**`):
  - `GET`, `GET /usage`;
  - `POST /types { group, label }`;
  - `PATCH /types/:typeId { label?, archived? }`;
  - `PUT /groups/:group/types-order { ids }`.

  Groups can't be created, archived or moved between, and there is no DELETE. Errors follow §3.2
  (`PRODUCER_ACCOUNT_TYPE_DUPLICATE`, `PRODUCER_ACCOUNT_TYPE_STALE_ORDER`); backend names them.
- Seeded with the notes' 29 types and their Arabic. The backend ships
  `PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED` for the app to bundle.

### 3.7 Compatibility
- **Set-2 builds** read `type` / `projectType` and send `type`, all unchanged in meaning.
- **New build on an old server:**
  - `GET /v1/taxonomy/project-types` answers `404` → mobile uses the 8-value enum picker and sends
    `type`;
  - `GET /v1/taxonomy/producer-account-types` answers `404` → the set-2 group cards (§5.4).

### 3.8 Backend states in its PR
- The 51 keys with their groups and `legacyType`.
- `LEGACY_PROJECT_TYPE_MAP` and how many projects were migrated per old value.
- The 29 account-type keys.
- Both endpoint paths, the `Cache-Control` value and the error codes.

---

## Part 4 — D: blocking with a reason (decision 7)

### 4.1 Endpoint (existing path, body grows)
`POST /v1/talents/me/block`, talent only. Today the body is `{ producerId }` and there is no
response body.
```ts
BlockReasonValues = ['UNPROFESSIONAL','HARASSMENT','SCAM','PAYMENT','UNSAFE','NOT_INTERESTED',
  'OTHER'] as const;                           // owner's choice, 2026-12-16 (labels below)

BlockProducerInput = z.object({
  producerId: z.string(),                      // producer PROFILE id (unchanged)
  reason: z.enum(BlockReasonValues).optional(),   // optional: set-2 builds don't send it
  note: z.string().trim().max(500).optional(),    // required (min 1) when reason === 'OTHER'
  alsoReport: z.boolean().default(false),
});

// 200 (was empty)
BlockProducerResult = {
  withdrawnApplications: number,
  declinedBookings: number,
  declinedInvitations: number,
  closedThreads: number,
  reportId: string | null,                     // set when alsoReport filed (or matched) a report
}
```
Reason labels (owner's choice, 2026-12-16):

| Reason | EN | AR |
|---|---|---|
| `UNPROFESSIONAL` | Unprofessional behaviour | تعامل مش احترافي |
| `HARASSMENT` | Harassment or abuse | تحرّش أو إساءة |
| `SCAM` | Scam or a suspicious request | نصب أو طلب مريب |
| `PAYMENT` | A payment problem | مشكلة في الفلوس |
| `UNSAFE` | I didn't feel safe | محستش إني في أمان |
| `NOT_INTERESTED` | Not interested in their work | مش مهتم بشغلهم |
| `OTHER` | Something else | حاجة تانية |

Errors:
- `400 VALIDATION_FAILED`, for example `OTHER` without a note (`path: ['note']`);
- `404 NOT_FOUND` (unknown producer);
- `409 TALENT_BLOCK_LIMIT` (exists).

### 4.2 The cascade: one transaction, run on every block
It runs whether or not a reason was sent, and set-2 builds get it too. On commit:
- **Applications.** The talent's `SUBMITTED` and `SHORTLISTED` applications on that producer's
  projects → `WITHDRAWN`. (Their pending tape requests were declined too, until self-tape was
  removed; see SIMPLIFICATION.md.)
- **Bookings.** `ISSUED` bookings from that producer → `DECLINED`. `ACCEPTED` bookings are **not**
  touched (see open questions); the confirmation sheet tells the talent they stay.
  *Superseded 2026-12-18 by `simplification/02-block-after-booking.md`: `ACCEPTED` bookings whose
  shoot has not ended → `CANCELLED`, and the producer's posts answer `THREAD_CLOSED`.*
- **Invitations.** `PENDING` invitations from that producer → `DECLINED`.
- **Threads.** Every thread between the two → `CLOSED` / `ARCHIVED`. Posting then answers the
  existing `THREAD_BLOCKED`. Unblocking does not reopen anything.
- **Notices.** No per-item notices (`APPLICATION_WITHDRAWN`, `BOOKING_DECLINED`, invite notices)
  and no thread system messages that mention a block.
- **Repeat block.** Blocking an already-blocked producer: `200`, the cascade re-runs (counts are
  usually 0), and the reason and note are updated when sent.
- **Rollback.** If any step fails, nothing changes (no block row, no report, no notices).

### 4.3 Reason and report → moderation
- The reason and note are stored on the block row and shown to admins in moderation, never to the
  producer.
- When `alsoReport` is true, the same transaction creates a report:
  - `subjectType: 'PRODUCER_PROFILE'`, `subjectId: producerId`, `notes: note`;
  - reason mapped:

    | Block reason | Report reason | Report priority |
    |---|---|---|
    | `HARASSMENT` | `HARASSMENT` | `HIGH` |
    | `UNSAFE` | `OTHER` | `HIGH` |
    | `SCAM` | `FAKE_PROFILE` | as today |
    | `UNPROFESSIONAL`, `PAYMENT`, `NOT_INTERESTED`, `OTHER`, none | `OTHER` | as today |

  - The block reason travels with the report, so moderation sees it.

  - If the report deduplication finds an open report from this talent on this producer, the
    backend returns that report's id instead of failing the block.

### 4.4 Neutral notice to the producer
- **One notice per affected project** (a project where something above changed); nothing when
  nothing changed.
- **Type:** `TALENT_UNAVAILABLE` (backend names it; mobile follows).
- **Fields:** `subjectType: 'project'`, `subjectId: projectId`, `actionRoute: /projects/<projectId>`,
  priority `STANDARD`.
- **Copy:** EN "<name> is no longer available for <project>." The AR follows
  `docs/i18n/ar-eg-style.md`. It never says "blocked" or gives a reason.
- Set-2 builds show it from the server-rendered title and body, as with any new type.
- No producer → talent block (decision 7). Nothing is added on the producer side.

### 4.5 Compatibility
- Set-2 builds send `{ producerId }`, ignore the body and get the cascade.
- **New build on an old server.** This assumes the old block DTO is not `.strict()`, so extra keys
  are stripped and the block succeeds; the backend confirms in its PR. Mobile reads an empty body
  as an old server. If `alsoReport` was on, mobile files the report itself with `POST /v1/reports`
  using the §4.3 mapping, and it doesn't claim that applications were withdrawn.

### 4.6 Backend states in its PR
- The final reason values.
- That the old DTO is not strict.
- How it finds "that producer's projects" (projects owned by the producer profile).
- Report deduplication behaviour.
- Notice type and priority.

---

## Part 5 — A2: producer sign-up extras (decision 4)

### 5.1 Profile fields
```ts
CreateProducerProfileInput += {
  accountGroup?: ProducerAccountGroup,
  accountTypeKey?: string,                     // 1..64, a non-archived type in accountGroup
  contactName?: string,                        // trimmed, 2..80; organisations only
  jobTitle?: string,                           // trimmed, 2..80; organisations only
  about?: string,                              // trimmed, ≤ 1000
  socialLinks?: SocialLinksInput,              // talent's SocialLink rules; WEBSITE not allowed (use `website`)
}
// companyType becomes optional: exactly one of companyType | accountGroup is required on create.
UpdateProducerProfileInput: all of the above optional; contactName, jobTitle, about nullable (null clears).
// logoKey and website: unchanged (both optional).
```
- `contactName` and `jobTitle` are **optional on the wire**, because set-2 builds don't send them.
  The new app requires them for organisations.
- Either field sent non-null for an `INDIVIDUAL` account → `400 VALIDATION_FAILED` (path = the
  field).
- `accountTypeKey` that is unknown, archived, or outside `accountGroup` →
  `400 PRODUCER_ACCOUNT_TYPE_INVALID`, `params: { accountTypeKey, accountGroup }`. Backend names
  it; mobile follows.
- `accountGroup` sent without `accountTypeKey` → the group's default type (§5.2).
- Platforms: the backend may add `LINKEDIN` to `SocialPlatformValues` (host `linkedin.com`); it is
  additive, and mobile adds the icon. Backend names it; mobile follows.

Views:
- `ProducerPublicView` (and `DiscoverRoleProducer`) += `accountGroup`, `accountTypeKey`, `about`
  (nullable), `socialLinks`. Mobile ports them optional and resolves labels from the cached account
  type list; an unknown key hides the line.
- `ProducerOwnView` += `contactName`, `jobTitle` (nullable). These are **not** in the public view
  (see open questions); admins see them in review.
- `companyType` and `entityType` stay in every view where they are today.

### 5.2 One rule for group, `companyType` and `entityType` (decision for the owner)
The **group decides everything**; the type never changes `entityType`.

| `accountGroup` | `companyType` (emitted for set-2 builds) | `entityType` | default type (existing rows) |
|---|---|---|---|
| `PRODUCTION_COMPANY` | `studio` | `COMPANY` | Media Production house |
| `AGENCY` | `agency` | `COMPANY` | Advertising Agency |
| `INDEPENDENT` | `freelance` | `INDIVIDUAL` | Producer |
| `BRAND` | `brand` | `COMPANY` | Brand |

- This is set 2's rule unchanged (`freelance` ⇒ `INDIVIDUAL`, everything else ⇒ `COMPANY`), so no
  existing `entityType` changes.
- Existing rows get `accountGroup` and the default `accountTypeKey` from `companyType` in the
  migration. The default-type keys come from §3.6; backend names them.
- A sent `companyType` / `accountGroup` / `entityType` that disagrees with the table →
  `400 VALIDATION_FAILED` (the set-2 behaviour for `entityType`, extended).
- Set-2 build sends only `companyType` → the server derives `accountGroup`. On a group change it
  resets `accountTypeKey` to the new group's default when the current type isn't in that group.
- A group change that flips `entityType` is refused, as set 2 does today: the app locks it in Edit
  profile. The backend states the code it already returns; if it has none, it adds
  `409 PRODUCER_ENTITY_TYPE_LOCKED`.

### 5.3 Sign-up flow (mobile, for reference)
1. Group (4 cards).
2. Type (that group's non-archived types from the cached list).
3. Profile: name, contact name and job title (organisations), mobile number, governorate, city;
   optional logo, about, website, social links.
4. Verification ("Later" allowed).

Both ways out land on Create project. Verification and the publish gate are set 2's, unchanged.

### 5.4 Compatibility
- New build on an old server: `GET /v1/taxonomy/producer-account-types` answers `404` → the set-2
  wizard (group → profile → verification), sending `companyType` and none of the new fields.
- Set-2 builds on a set-3 server: unchanged behaviour. Their producers get the default type for
  their group.

### 5.5 Backend states in its PR
- Final field names and limits.
- The default type key per group.
- Whether `LINKEDIN` was added.
- The code for a refused group flip.
- That admin review shows the new fields.

---

## Notifications in this set
| Type | To | `subjectType` | `actionRoute` | Priority |
|---|---|---|---|---|
| `TALENT_UNAVAILABLE` (new; backend names it) | producer | `project` | `/projects/<projectId>` | `STANDARD` |

No other new notifications. The B1 prompts are in-app only. Taxonomy changes notify nobody.

## Open questions for the owner
1. ~~**Accepted bookings on block.**~~ **Answered 2026-12-18:** a block cancels `ACCEPTED`
   bookings whose shoot has not ended; ended ones stay, read only. See
   `simplification/02-block-after-booking.md`.
2. ~~**Block reasons.**~~ **Answered 2026-12-16:** the owner chose the seven reasons in §4.1
   (Other needs a note).
3. **Group decides `entityType`.** "Independent professional" ⇒ individual (ID only); the other
   three groups ⇒ company (company papers), whatever the type. Is there any account type inside
   Agency, Production company or Brand that is really one person and should verify with an ID?
4. **Contact person visibility.** `contactName` and `jobTitle` are shown only to the producer and
   admins, not to talent. Should talent see them on the producer profile?
5. **Accent levels.** Should the new Accents section carry a level (e.g. the LANG scale), or just
   "can do it" (no level, as proposed)?

## Not in this contract
- Referral codes on talent sign-up: a separate session designs them. This contract only promises not
  to collide (see Rules).
- Audio uploads or voice samples: `AUDIO` stays retired.
- Producer → talent blocking.
- Producer verification kinds, the summary and the publish gate: set 2, unchanged.
- The admin repo UI for the three lists and the moderation view: tracked by the backend session.
- The Arabic for the ~415 skills, 51 project types and 29 account types: the import data, reviewed
  per PLAN B2. This contract only fixes how labels travel.
- Mobile screen design: the picker art for the 9 types, prompt cards, the grouped pickers and the
  block sheet.
- Kid accounts: `KIDS`-audience skill groups behave as today.
