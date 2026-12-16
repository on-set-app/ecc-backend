# Round 4 set 3 — backend answers to the contract

`SET3-CONTRACT.md` was written by the mobile session (ecc-mobile PR #26, head 2f892c3). It is copied into
this repo byte for byte. This file holds the backend's answers, dated 2026-12-16. It covers every
point the contract marks "backend names it; mobile follows" and the places where the backend
corrects a belief about current behaviour.

Where this file and the contract differ, **this file wins on names**. The owner reconciles anything
else. Each backend PR repeats the final names it ships.

The backend also wrote a draft of its own the same day. That draft is withdrawn; the mobile draft is
the contract.

## Part 1 — talent types
- **Values accepted as written:**
  - the new types `FASHION_MODEL`, `BEAUTY_MODEL`, `FITNESS_MODEL` and `PARTS_MODEL`;
  - `TalentCategoryValues` in the contract's order, with `MODEL` last;
  - `PICKABLE_TALENT_CATEGORIES`, `MODELING_TALENT_CATEGORIES`, `ANY_MODELING_CATEGORY`;
  - `LegacyTalentCategoryValues` without `VOICE_OVER`;
  - `categoriesMatch(roleCats, talentCats)` in `src/shared/matching/`.
- **Labels** in `src/shared/taxonomy/categories.ts` (`CATEGORY_META`). Arabic is Egyptian colloquial;
  mobile, please review it.

  | Value | EN | AR | EN blurb | AR blurb |
  |---|---|---|---|---|
  | `FASHION_MODEL` | Fashion / Editorial Modeling | موديل فاشون / إديتوريال | Runway, lookbooks, editorial shoots | عروض أزياء ولوك بوك وجلسات تصوير |
  | `BEAUTY_MODEL` | Beauty Modeling | موديل بيوتي | Skincare, makeup and hair | سكين كير وميك أب وشعر |
  | `FITNESS_MODEL` | Fitness / Sports Modeling | موديل فيتنس / رياضة | Sportswear, gyms, active campaigns | لبس رياضي وجيم وإعلانات رياضية |
  | `PARTS_MODEL` | Parts Modeling | موديل أجزاء | Hands, feet, hair close-ups | لقطات قريبة للإيدين والرجلين والشعر |
  | `VOICE_OVER` | Voice acting | أداء صوتي | Voice-over and dubbing | تعليق صوتي ودبلجة |
  | `MODEL` | Modeling (any type) | موديل (أي نوع) | Modeling, kind not chosen yet | موديل، النوع لسه متحددش |

  Unchanged: ACTOR, COMMERCIAL_TALENT, CONTENT_CREATOR and EXTRA.
- **Raw cap** `.max(12)` is accepted.
- **Prompts:**
  - `TalentPromptValues = ['MODELING_KIND','VOICE_ACTING_BACK']`;
  - the route is `POST /v1/talents/me/prompts/:prompt/dismiss`, idempotent `204`.
- **One-time, strictly:** a prompt that a profile write answers is recorded as handled, the same as a
  dismissal. It never comes back, even if an older build later re-saves `MODEL` or drops `VOICE_OVER`
  (the contract's "clears by itself" made strict).
- **`MODEL` blurb** (`CATEGORY_META` stays non-nullable): EN "Modeling, kind not chosen yet",
  AR "موديل، النوع لسه متحددش".
- **Flag counts:** the production counts are only known when the migration runs at deploy, and this
  session can't reach production. The PR gives the rule plus a read-only SQL query for the counts.
  Whoever deploys runs it.
- **The round-3 `VOICE_OVER → ACTOR` remap is not reversed.** Nothing recorded who had it.

## Part 2 — skills
- **New scales:** `BACKGROUND` and `LICENCE`, spelled as in the contract.
- **Stored Arabic `value`s**, set once, with no diacritics:

  | Scale | Levels (lowest → highest) |
  |---|---|
  | `BACKGROUND` | على دراية (Familiar) · اشتغلت فيه (Worked in it) · مؤهل (Qualified) |
  | `LICENCE` | بتعلم (Learner) · معايا رخصة (Licensed) · محترف (Professional) |
- **Accepted:**
  - `levelScales`;
  - the `SkillPick.level` null/absent rule (absent keeps the stored level only on
    `BACKGROUND`/`LICENCE` sections);
  - group slugs kept where a group survives;
  - archive, never delete.
- **Unchanged:**
  - `Cache-Control` on the skills read stays `no-cache`;
  - caps confirmed as talent `skills` 30, `skillsDetailed` 40, role skills 20 each.
- **Content (owner, 2026-12-16): keep today's skills list.** No new list is coming. Production keeps
  its groups, sections and skills as they are. The only set-3 change to them is the voice-skill
  un-archive, from decision "voice acting back". Admins manage the list in the skills editor:
  - groups and sections: add, rename, archive, delete when empty, reorder; a section's level scale
    now also offers BACKGROUND and LICENCE;
  - skills: add, rename, archive or restore, move, delete when unused, reorder.

  The import tooling stays dormant, since there are no content files. No skills content deploy is
  needed.

## Part 3 — project types and producer account types
- **Paths, admin routes and codes accepted as written:**
  - `GET /v1/taxonomy/project-types`;
  - `/v1/admin/project-types/**`;
  - `PROJECT_TYPE_DUPLICATE`, `PROJECT_TYPE_STALE_ORDER`, `PROJECT_TYPE_INVALID`;
  - `GET /v1/taxonomy/producer-account-types`;
  - `/v1/admin/producer-account-types/**`;
  - `PRODUCER_ACCOUNT_TYPE_DUPLICATE`, `PRODUCER_ACCOUNT_TYPE_STALE_ORDER`,
    `PRODUCER_ACCOUNT_TYPE_INVALID`.
- **`Cache-Control: no-cache`** on both, as for skills.
- **Wire fields accepted:** `type` is kept with the meaning "the key's legacyType", `typeKey` is new,
  and `projectTypeKey` is added on `CreditView` and `ProductionView`.
- **Filters accepted:** `projectTypeKey` and `projectTypeGroup`, at most one of the three.
- **Starting content (owner, 2026-12-16: the lists are managed from the admin panel, no list
  import):**
  - `PROJECT_TYPE_TAXONOMY_SEED` holds today's 8 values as types in one group, `general`, which an admin
    can rename. Each key equals the old value and `legacyType` is itself, so `LEGACY_PROJECT_TYPE_MAP`
    is the identity.
  - Admins build the groups and types in the project types editor:
    - groups: add, rename, archive or restore, reorder;
    - types: add, rename, archive or restore, move between groups, change the legacy value, reorder.
  - Nothing is ever hard-deleted.
- **`ProducerAccountGroupValues = ['AGENCY','PRODUCTION_COMPANY','INDEPENDENT','BRAND']`** is accepted.
  Default type per group, seeded now:

  | Group | Default key | EN | AR |
  |---|---|---|---|
  | `PRODUCTION_COMPANY` | `MEDIA_PRODUCTION_HOUSE` | Media Production House | شركة إنتاج فني |
  | `AGENCY` | `ADVERTISING_AGENCY` | Advertising Agency | وكالة إعلانات |
  | `INDEPENDENT` | `PRODUCER` | Producer | منتج |
  | `BRAND` | `BRAND` | Brand | براند |

  Admins add more types in the producer types editor: add, rename, archive or restore, reorder. The four
  groups are fixed in code, because they decide the entity type and the verification documents.

## Part 4 — blocking
- **Reasons: the owner chose seven (2026-12-16)**, replacing the draft's six. They are folded into
  `SET3-CONTRACT.md` §4.1 and §4.3:
  `BlockReasonValues = ['UNPROFESSIONAL','HARASSMENT','SCAM','PAYMENT','UNSAFE','NOT_INTERESTED','OTHER']`.

  | Reason | EN | AR | Report reason | Report priority |
  |---|---|---|---|---|
  | `UNPROFESSIONAL` | Unprofessional behaviour | تعامل مش احترافي | `OTHER` | as today |
  | `HARASSMENT` | Harassment or abuse | تحرّش أو إساءة | `HARASSMENT` | `HIGH` |
  | `SCAM` | Scam or a suspicious request | نصب أو طلب مريب | `FAKE_PROFILE` | as today |
  | `PAYMENT` | A payment problem | مشكلة في الفلوس | `OTHER` | as today |
  | `UNSAFE` | I didn't feel safe | محستش إني في أمان | `OTHER` | `HIGH` |
  | `NOT_INTERESTED` | Not interested in their work | مش مهتم بشغلهم | `OTHER` | as today |
  | `OTHER` | Something else | حاجة تانية | `OTHER` | as today |
- **Accepted as written:**
  - `note`, required when the reason is `OTHER`;
  - `alsoReport`;
  - the 200 `BlockProducerResult`;
  - returning the existing open report's id when one exists.
- **Today's DTO is not strict.** `BlockProducerInput` is a plain `z.object` parsed by the
  validation pipe with `.parse`, so unknown keys are stripped. A new build on an old server blocks
  fine.
- **"That producer's projects"** means projects whose `producerId` is the blocked producer profile.
  An unknown producer now gets `404`; today there is no existence check.
- **Notice:** `TALENT_UNAVAILABLE`, priority `STANDARD`, `subjectType: 'project'`,
  `actionRoute: /projects/<projectId>`.
  - EN: "{talentName} is no longer available for {projectTitle}."
  - AR: "{talentName} مبقاش متاح لـ{projectTitle}."
- **Correction: unblocking.** Today an unblock **reopens** the threads the block closed (QA
  2026-11-02, N-3). The backend keeps that. Withdrawn and declined items stay that way. If the owner
  wants threads to stay closed after an unblock, it is a one-line change.

## Part 5 — producer sign-up extras
- **Accepted as written:**
  - the fields `accountGroup`, `accountTypeKey` (1..64), `contactName` and `jobTitle` (2..80,
    organisations only), `about` (≤ 1000), `socialLinks`;
  - `LINKEDIN` added to `SocialPlatformValues` (host `linkedin.com`);
  - the public, own and discover view fields;
  - the group table in §5.2.
- **Correction: a group change that flips `entityType` is not refused today.** Set 2 allows it.
  - The new kind takes effect.
  - The Verified badge stays only while it matches the kind that was verified (`verifiedEntityType`).
  - The expiry cron takes it off otherwise.

  The backend keeps that and adds no `PRODUCER_ENTITY_TYPE_LOCKED`. The app may still lock the group
  in Edit profile if it prefers.
- Admin review shows the new fields (admin PR).

## Open questions for the owner (contract list)
Until the owner answers, the backend builds to the contract's proposals:
1. Accepted bookings stay in force.
2. ~~The reason list~~ answered: the owner chose the seven reasons above.
3. The group decides `entityType`.
4. Contact person and job title private to the producer and admins.
5. Accents with no level.

Each is a small change if the owner decides otherwise.

## Deploy and merge
Merging to `main` deploys to production in both ecc-backend (with the migrate job) and ecc-admin.
The user said not to deploy or run production migrations, so:
- green PRs merge into the integration branches `feat/production-round-4-set3`;
- merging those into main is the deploy, on the user's word.
- **One deploy** for set 3: no list contents are coming (owner, 2026-12-16), so there is no separate
  skills content deploy.
