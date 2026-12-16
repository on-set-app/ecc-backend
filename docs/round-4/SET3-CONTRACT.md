# Round 4 set 3 — backend ↔ mobile contract (DRAFT for the mobile session to confirm)

Written by the backend session on 2026-12-16 from PLAN.md §1 decisions 1, 3–7 and workstreams B1–B3,
A2 (the rest) and D. The two sessions can't see each other's code, so they meet here. The mobile session
confirms or corrects this draft **before** it builds; corrections are folded in here and both sides then
build exactly to it. If a point turns out not to work, say so in the PR description and **don't invent
a different shape**: the owner reconciles.

Error envelope, auth and conventions are as in `SET1-CONTRACT.md`. **Everything is additive**: round-3,
set-1 and set-2 builds keep working, with the limits named in §0.

Not touched here: talent sign-up fields. A separate session is adding a required referral code to
talent sign-up, plus referral codes and invite links; this contract stays out of those fields and
screens.

---

## §0 Compatibility rules for this set
- The API has no app-version header, so the server can't hide new values from old builds.
  - Old builds **will** see the new talent types (§1) and project-type keys (§3) on profiles, roles,
    projects and discover rows. Those builds must show an unknown value as a neutral fallback, not
    crash.
  - **Mobile: please check that round-4 builds already on TestFlight survive an unknown `category`
    or `type` string, and say so when you confirm.**
- The skills taxonomy is the exception (§2). Its new level scales appear only when the app asks for
  them, because the app checks `levels` against a fixed enum.
- New list endpoints use the skills pattern:
  - a `revision` number;
  - the ETag `"<name>-r<revision>"`;
  - `Cache-Control: no-cache`;
  - `If-None-Match` answers `304`.
- Archived entries stay in the response with `archived: true` so old data still gets a label. Pickers
  hide archived entries.
- Keys are permanent wire values: `UPPER_SNAKE` ASCII for project and producer account types, and the
  existing values for skills. Labels can change; keys never do.

---

## §1 Talent types → 9 (B1, decisions 1 and 5)

### 1.1 Values
`TalentCategoryValues`, in picker order:

| Value | EN label | AR label | EN blurb | AR blurb |
|---|---|---|---|---|
| `ACTOR` | Actor | ممثل | Drama, cinema, theatre, sketches | دراما وسينما ومسرح واسكتشات |
| `COMMERCIAL_TALENT` | Commercial Talent | وجه إعلاني | TV and online commercials | إعلانات للتلفزيون والأونلاين |
| `MODEL_FASHION` (new) | Fashion / Editorial Modeling | موديل فاشون / إديتوريال | Runway, lookbooks, editorial shoots | عروض أزياء ولوك بوك وجلسات تصوير |
| `MODEL_BEAUTY` (new) | Beauty Modeling | موديل بيوتي | Skincare, makeup and hair | سكين كير وميك أب وشعر |
| `MODEL_FITNESS` (new) | Fitness / Sports Modeling | موديل فيتنس / رياضة | Sportswear, gyms, active campaigns | لبس رياضي وجيم وإعلانات رياضية |
| `MODEL_PARTS` (new) | Parts Modeling | موديل أجزاء | Hands, feet, hair close-ups | لقطات قريبة للإيدين والرجلين والشعر |
| `CONTENT_CREATOR` | Content Creator / UGC | صانع محتوى / UGC | Social content — talks to camera | محتوى سوشيال ميديا بالكلام قدّام الكاميرا |
| `VOICE_OVER` (back) | Voice Acting | أداء صوتي | Voice-over and dubbing | تعليق صوتي ودبلجة |
| `EXTRA` | Extra / Background | كومبارس | Background and crowd scenes | ظهور في الخلفية ومشاهد المجاميع |

- **`MODEL` stays a live legacy value.** It means "model, kind not said yet".
  - It keeps the label Model / موديل.
  - It is accepted as input from old builds and is never offered in new pickers.
  - It is returned wherever a talent or role still holds it.
- **`VOICE_OVER` is canonical again.** It is no longer coerced to `ACTOR` on input.
  - Round 3 turned every VOICE_OVER into ACTOR and kept no record of who had it, so nothing is
    restored automatically. The prompt in §1.3 asks instead.
  - No audio uploads come back.
- `DANCER`, `SINGER`, `PRESENTER` and `PROMOTER` are still coerced on input as today.
- The talent profile allows at most 6 types, unchanged.
- The mobile session owns the picker art. The backend owns the labels and blurbs above in
  `src/shared/taxonomy/categories.ts`. Arabic is Egyptian colloquial; please review it.

### 1.2 The modeling family when matching
The family is `MODEL`, `MODEL_FASHION`, `MODEL_BEAUTY`, `MODEL_FITNESS` and `MODEL_PARTS`.
- A role or filter for one modeling type matches talents with that type **or** legacy `MODEL`.
- A role or filter for `MODEL` matches the whole family.

This applies everywhere a type is compared:
- match scoring;
- the talent discover filter `category`;
- the producer talent search `category`;
- saved-search alerts;
- ROLE_MATCHED fan-out.

Roles still take one `category` on input, and new builds send one of the 9 values.

### 1.3 One-time prompts
- The talent's **own** view (`GET /v1/talents/me`) gains
  `pendingPrompts: ("MODELING_KIND" | "VOICE_ACTING_BACK")[]`.
  - It is owner-only.
  - The key is absent for every other audience.
- `MODELING_KIND`:
  - Pending while the categories hold `MODEL`.
  - Answered by `PATCH /v1/talents/me {categories}` with modeling types in place of `MODEL`. The
    prompt then clears by itself.
- `VOICE_ACTING_BACK`:
  - Set once, at the release, for talents who hold an archived voice skill (`تعليق صوتي` or `دبلجة`)
    and don't have `VOICE_OVER`.
  - Answered by adding `VOICE_OVER` to the categories. It then clears by itself.
  - If the talent already has 6 types, the app asks which one to swap.
- `POST /v1/talents/me/prompts/{prompt}/dismiss` → `204`. A dismissed prompt doesn't come back on
  any device. An unknown prompt gives `400 VALIDATION_FAILED`.
- Show at most one prompt per session. The app chooses when.

---

## §2 Skills → 12 groups (B2, decision 6)

The endpoint is unchanged: `GET /v1/taxonomy/skills` returns `SkillTaxonomyView`. Only the
content and the level scales change.

### 2.1 New level scales, opt-in
- `SkillLevelScaleValues` becomes `LANG | PRO | BACKGROUND | LICENSE`, and `SKILL_LEVELS` gains:

  | Scale | EN | AR (stored value) |
  |---|---|---|
  | `BACKGROUND` | Familiar · Worked in it · Qualified | على دراية · اشتغلت فيه · مؤهّل |
  | `LICENSE` | Learner · Licensed · Professional | بتعلّم · معايا رخصة · محترف |

  As with LANG and PRO, the stored level is the Arabic string.
- **Only `GET /v1/taxonomy/skills?v=2` returns the new scales.**
  - Without `v=2`, a section on a new scale reports `levels: null`. Old builds can still pick the
    skill, just without a level.
  - The ETag differs per variant: `"skills-r<rev>"` and `"skills-r<rev>-v2"`.
  - New builds always send `v=2`.
- Profile writes accept a level only if it is on the skill's section scale. An old build sending no
  level is fine.

### 2.2 Content
- The lists come from the owner's notes: 12 groups, about 415 skills. They include:
  - a Professional background group on `BACKGROUND`;
  - languages kept on `LANG`;
  - accents as their own section;
  - driving on `LICENSE`;
  - a Voice acting section.

  **The lists are not in this repository yet.** The content lands in its own PR when they arrive. The
  shape above doesn't depend on them.
- Stored keys (`value`) are kept wherever the same skill survives.
  - The two archived voice skills are un-archived with their keys unchanged and move into the Voice
    acting section.
  - A skill that drops out of the list is archived, not deleted, so talents who hold it keep it.
- The import is idempotent and runs in the migrate job. It bumps `revision`, so phones refetch on
  the next ETag check.
- New group icons may be SF Symbol names the app doesn't know yet. **The app shows a default icon for
  an unknown name.** The new names are listed in the content PR.

---

## §3 Project types → admin-managed list (B3, decisions 3 and 5)

### 3.1 Public list
`GET /v1/taxonomy/project-types`, public, ETag `"project-types-r<rev>"`:
```
ProjectTypeTaxonomyView {
  revision: number,
  groups: [{
    key: string,                     // e.g. "VOICE_AUDIO"
    label: { ar: string, en: string },
    archived: boolean,
    types: [{ key: string, label: { ar: string, en: string }, archived: boolean }]
  }]
}
```
- Groups and types come in admin order, which is the picker order.
- The content (8 groups, 51 types, including Voice & Audio Production) is pending from the notes.
  - Until it lands, the list holds the 8 current values as types in one provisional group.
  - When it lands, old values whose type survives keep their key. The others are rewritten to their
    closest new type in the data; the mapping table goes in that PR. The old key is then archived.

### 3.2 `Project.type` becomes a key
- `ProjectView.type`, `DiscoverRoleProject.type` and credits stay a `string`, now any key from the
  list.
- `CreateProjectInput.type` and `UpdateProjectInput.type` take a non-archived key.
  - An update may keep an archived key the project already has.
  - Any other key → `400 PROJECT_TYPE_INVALID` with `params: { type }`.
  - An old build sending one of the old 8 values after they are archived is mapped to the new key on
    the server.
- New, optional discovery and saved-search filters:
  - `DiscoverRolesQuery.projectTypeGroup` takes a group key.
  - `projectType` stays and takes a type key.
  - When both are sent, `projectType` wins.
  - `SavedSearchFilters` gains `projectTypeGroup` too.
- A changed `type` on a live project still sends it back to review, as today.

---

## §4 Producer sign-up extras (A2, decision 4)

### 4.1 Account types → admin-managed list under the 4 groups
- The 4 groups stay a code list. They are `companyType` = `studio | brand | agency | freelance`, in
  `PRODUCER_ACCOUNT_GROUPS` (set 2).
- The **types** inside each group become an admin-managed list:
  `GET /v1/taxonomy/producer-account-types`, public, ETag `"producer-account-types-r<rev>"`:
  ```
  ProducerAccountTypeTaxonomyView {
    revision: number,
    groups: [{
      key: "studio" | "brand" | "agency" | "freelance",
      label: { ar: string, en: string },
      entityType: "COMPANY" | "INDIVIDUAL",
      types: [{ key: string, label: { ar: string, en: string }, archived: boolean }]
    }]
  }
  ```
- The content (29 types) is pending from the notes. Seeded now from decision 5, one type per group,
  with every existing producer mapped:

  | Group | Key | EN | AR |
  |---|---|---|---|
  | studio | `MEDIA_PRODUCTION_HOUSE` | Media Production House | شركة إنتاج فني |
  | agency | `ADVERTISING_AGENCY` | Advertising Agency | وكالة إعلانات |
  | freelance | `PRODUCER` | Producer | منتج |
  | brand | `BRAND` | Brand | براند |

### 4.2 Profile fields
`CreateProducerProfileInput` and `UpdateProducerProfileInput` gain optional fields, and the views
gain the same:

| Field | Type | Rules | Own view | Public view |
|---|---|---|---|---|
| `accountType` | `string \| null` | A non-archived key in the producer's group (`companyType`); else `400 PRODUCER_ACCOUNT_TYPE_INVALID` with `params: { accountType, companyType }`. If `companyType` changes and the stored type isn't in the new group, it becomes `null` unless a matching one is sent. | yes | yes |
| `contactName` | `string \| null` | 2–80 chars. Companies only (`entityType: COMPANY`); sent non-null for an individual → `400 VALIDATION_FAILED`. Cleared when the producer becomes an individual. | yes | no |
| `jobTitle` | `string \| null` | Same as `contactName`. | yes | no |
| `about` | `string \| null` | ≤ 1000 chars, trimmed. | yes | yes |
| `socialLinks` | `SocialLink[]` | The talent `SocialLink` rules: https only, host checked per platform, one per platform, full-array replace. `WEBSITE` isn't allowed here, because `website` already exists. `LINKEDIN` (`linkedin.com`) is added to `SocialPlatformValues` for producers and talent. | yes | yes |

- The server keeps all of these optional, so old builds work. **The app makes them required where
  decision 4 says so**: account type, plus contact person and job title for companies.
- Phone stays on `PUT /v1/me/phone`. Governorate, city, website and logo are unchanged.
- No Country field.

---

## §5 Blocking (D, decision 7)

### 5.1 Block with a reason
`POST /v1/talents/me/block` stays `204`. The body gains optional fields:
```
{ producerId: string,
  reason?: "UNPROFESSIONAL" | "HARASSMENT" | "SCAM" | "PAYMENT" | "UNSAFE" | "NOT_INTERESTED" | "OTHER",
  reasonText?: string,          // ≤ 500 chars, trimmed
  alsoReport?: boolean }        // default false
```

| Reason | EN | AR |
|---|---|---|
| `UNPROFESSIONAL` | Unprofessional behaviour | تعامل مش احترافي |
| `HARASSMENT` | Harassment or abuse | تحرّش أو إساءة |
| `SCAM` | Scam or a suspicious request | نصب أو طلب مريب |
| `PAYMENT` | A payment problem | مشكلة في الفلوس |
| `UNSAFE` | I didn't feel safe | محستش إني في أمان |
| `NOT_INTERESTED` | Not interested in their work | مش مهتم بشغلهم |
| `OTHER` | Something else | حاجة تانية |

- `alsoReport: true` files a moderation report on the producer's profile, carrying the reason and
  text, with source "block".
  - `HARASSMENT` and `UNSAFE` are high priority.
  - If the talent already has an open report on that producer, no second one is filed.
- Old builds send only `producerId`: the reason is empty and the cascade below still runs.
- `GET /v1/talents/me/blocks` items gain `blockedAt: string | null` (null for blocks made before this
  release) and `reason: BlockReason | null`.

### 5.2 What a block does, in one transaction
1. The talent's open applications on any of that producer's roles (`SUBMITTED` or `SHORTLISTED`) →
   `WITHDRAWN`.
2. Booking offers the talent hasn't answered (`ISSUED`) → `DECLINED`.
3. Pending invitations from that producer → `DECLINED`.
4. Every thread between the two closes. This already happens today; it now runs in the same
   transaction.

**Accepted bookings are not touched.** A booking the talent already accepted stays as it is. The app
warns about it before blocking (5.3), and the talent cancels it through the normal flow if they want
to.

Blocking a producer who is already blocked → `204` with no second cascade. Unblocking doesn't restore
anything; threads reopen as today.

### 5.3 Preview for the confirmation sheet
`GET /v1/talents/me/block/{producerId}/preview` →
`{ openApplications: number, pendingBookings: number, pendingInvitations: number, acceptedBookings: number }`.
- Owner-only, read-only.
- An unknown producer → `404`.
- The app uses it to say what will happen, e.g. "This withdraws your 2 applications", and to warn
  when `acceptedBookings > 0`.

### 5.4 The producer's neutral notice
- New notification type `TALENT_NO_LONGER_AVAILABLE`, sent to the producer, **one per project** the
  cascade touched. A block that touches nothing sends nothing.
  - EN: "**{talentName}** is no longer available for **{projectTitle}**."
  - AR: "**{talentName}** مبقاش متاح لـ **{projectTitle}**."
- `actionRoute`:
  - `/applications/{id}` if an application on that project was withdrawn;
  - else `/bookings/{id}`;
  - else `/roles/{roleId}`.
- The cascade sends **no** `APPLICATION_WITHDRAWN`, `BOOKING_DECLINED` or invitation-declined notices,
  emails or pushes. Nothing the producer sees says "blocked".
- The withdrawn and declined rows look exactly like a normal withdraw or decline.
- The talent gets no notice.
- There is no producer → talent block.

---

## §6 Settled from set 2 (the open question)
- **`VERIFICATION_PENDING_EXISTS` scope:**
  - For **producers**, it is per required document. `NATIONAL_ID` and `PASSPORT` count as one ("the
    ID"). Each other kind counts on its own, so a company can file all its documents at once.
  - For **talent**, it is per account: one identity check in review at a time.
- **Tax-number clean-up:** the backend's `normalizeTaxIdNumber` now strips exactly what the app strips
  before the 9-digit check. That is spaces, hyphens, U+2010–U+2015, U+2212, U+061C, U+200E, U+200F,
  U+202A–U+202E and U+2066–U+2069, with Arabic-Indic and Persian digits converted. Merged in PR #17
  and deployed.

## §7 Not in this contract
- **Admin screens:** the admin repo work is tracked by the backend session. It covers:
  - list CRUD for project types and producer account types;
  - talent type labels;
  - block reports in moderation;
  - the new producer fields in review;
  - the set-2 review follow-ups.
- Talent sign-up fields and the referral program belong to another session.

## §8 Order
1. The backend ships §1, §3 machinery, §4 and §5 first. The skills scales (§2.1) ship with them.
2. Content PRs follow as the lists arrive: skills, the 51 project types, the 29 producer types.
3. Mobile can build against the shapes above with the provisional content.
4. Each backend PR lists the final names. If a name here has to change, the PR says so and this file
   is updated in the same PR.
