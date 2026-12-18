# Production round 4 — plan

Source: Notion "“Production phase” Round 3 of edits" (Youssif Bassily's space), read 2026-12-11,
plus the user's follow-ups in chat on 2026-12-11.
Called round 4 here because `production-round-3-plan.md` already exists (voice-over removal,
admin-managed skills, Egyptian Arabic — merged and deployed 2026-11-25).

Testers wrote these notes against the **round-2 TestFlight build (2026-11-24)**. Round 3 is merged
but has never reached a phone (GitHub Actions blocked on billing).

---

## §0 Facts from the code (origin/main: mobile afa25ed, backend 466c933, admin 68b23de)

| Note | What the code does today |
|---|---|
| Sign-up with a used email logs into the old account | Confirmed. `AuthService.verifyOtp` with `signup` on an existing address consumes the code, signs in, and `applySignup` **overwrites the old account's fullName**. Whatever role was picked in the funnel is ignored. |
| Producer sign-up is missing data | `producer-onboarding.tsx` has 3 steps: company type (`studio/agency/freelance/brand`), name + location + website + phone, then review. There's no individual-vs-company split, no ID, no commercial register. Verification is a separate screen (`verify-producer.tsx`). After onboarding the producer lands on Me. |
| Talent account types | `TalentCategory` code list: ACTOR, MODEL, EXTRA, CONTENT_CREATOR, COMMERCIAL_TALENT. VOICE_OVER was retired in round 3. Its migration remapped VOICE_OVER → ACTOR on talents, roles and saved searches **without recording who** had it. The archived voice skills still on those profiles are the only trace. Roles target categories (`Role.categories`), so this list drives sign-up, the role builder, discovery and saved searches. |
| Skills (12 groups, ~415 skills) | Skills are DB data: SkillGroup → SkillSection → Skill, admin CRUD, revisioned public endpoint. Prod has 8 groups, 12 sections and 108 skills. Level scales: LANG and PRO. |
| Agency / producer account types (29 in 4 groups) | `ProducerProfile.companyType` is a free string limited by the app to 4 values. |
| Project types (51 in 8 groups) | `ProjectType` Postgres enum with 8 values. `Project.coverUrl` already exists. |
| Project dates | Shoot dates are already required to **submit**: the client checks on Review and the server returns `PROJECT_SHOOT_DATES_REQUIRED`. But the Dates step lets you skip them and only complains at the end. The **application deadline is optional** ("Leave empty to keep the call open"). |
| Tapping the verification notification | The push and bell row carry `actionRoute`. Producer kinds route to `/verify-producer`, the **submit form**. There's no producer page listing their checks. |
| Notification permission | We **do** ask. On first arrival at Home (talent `/hub`, producer `/me`) we show our explainer (`/notification-primer`): Continue leads to the iOS prompt, and "Not now" shows it again after 14 days, at most twice. Not at first launch, which is right per HIG. **Gap:** once the iOS answer is "no", or after two "Not now"s, the app never mentions notifications again. Only the saved-search alert screen offers Open Settings. |
| App-icon count | The push payload never sets `badge`, and the app never calls `setBadgeCountAsync`. Sound works (the user confirmed). |
| Validation errors | `toast.showErrors()` fans validation errors out into **up to 5 stacked toasts** anchored at the bottom (safe-area + 16pt), which is right over every sticky primary button. 14 call sites do this (producer onboarding/edit, profile edit, profile complete, project new/logistics/review, role builder, verify-producer). 92 `showError` calls more need auditing. |
| Bottom-sheet actions | `SheetHeader`/`FormSheet` (22 sheets) use `HeaderTextButton`: plain ink text, with the confirm verb semibold. Send buttons in sheets are styled one by one. |
| Chat suggested messages | `ChatQuickBar` is a horizontal `ScrollView` above the composer, hidden while the keyboard is open. It mixes producer action buttons and reply chips. The extra space between it and the input is most likely the horizontal ScrollView stretching vertically (no `flexGrow: 0`). To confirm on device. |
| Block | Talent → producer only (`TalentProfile.blockedProducers`). It's silent, takes no reason, and leaves applications, bookings and threads as they were. |
| Icons | SF Symbols (`expo-symbols`) on iOS, `@expo/vector-icons` elsewhere. Reanimated 4 is installed. No Lottie. |
| Intro screens | `/welcome` is one screen: a 3-slide illustrated carousel plus the account-type cards. |

## §1 Decisions

**From the user (2026-12-11):**
- **Voice acting comes back** as a talent type, a skill section and the Voice & Audio project types.
  **No audio samples.**
- Notification sound works. Notification asks get a "notifications are off" tip system (C2).
- The user will send the intro photos. Don't download them from Notion.
- Project shoot dates and the application deadline are **required**.
- Validation errors, sheet primary actions and the chat suggestions get reworked (F, E4, E5).

**Mine** (the user said "do the best approach"; override any of them):
1. **Extra stays.** The Notion list of talent types leaves it out, but extras are a core casting need,
   it's live data, and dropping it would remap real people into the wrong type. That makes 9
   types.
2. **Existing email at sign-up → tell them, don't sign in silently.** Only after the code is checked
   (so nobody can probe which emails exist), the API answers `409 ACCOUNT_EXISTS {role}` without
   using up the code. The app shows "This email already has a talent/producer account" with two
   choices: **Sign in** (same code, no second email) or **Use another email**. It never overwrites
   the old name.
3. **Producer account types and project types become admin-managed lists**, following the skills
   pattern: DB tables, revisioned public endpoint, admin CRUD with Arabic and English labels,
   archive instead of delete. Talent types stay a code list, because sign-up, roles, discovery and
   saved searches branch on them.
4. **Producer sign-up:**
   - Pick the group (Agency / Production company / Independent professional / Brand or direct
     client), then the type.
   - Profile: name, contact person and job title (organizations only), phone, governorate and city;
     optional logo, about, website and social links.
   - Verification: commercial register or company papers for organizations; national ID through
     the Didit flow talent already uses for individuals.
   - "Later" is allowed, but **the first project can't go live until verification is approved**.
     That rides on the existing first-project admin review.
   - At the end they land on **Create project**.
   - No Country field: the market is Egypt-only.
5. **Existing data is kept and mapped, never dropped.**
   - Talent `MODEL` → a one-time "which kind of modeling?" prompt; roles that target any modeling
     type keep matching them meanwhile.
   - Talents carrying the archived voice skills get a one-time "Voice acting is back — add it?"
     prompt.
   - Producer `studio/agency/freelance/brand` → Media Production house / Advertising Agency /
     Producer / Brand.
   - Old project types map to their closest new type (the table goes in the PR).
   - Skills keep their stored keys wherever the same skill survives, and the archived voice skills
     are un-archived.
   - Projects already live without a deadline keep running and are asked for one at their next
     edit.
6. **Skill structure asks from the notes:**
   - a Professional background group with its own level scale (Familiar / Worked in it /
     Qualified);
   - languages keep LANG levels and accents become their own section;
   - driving gets a licence scale (Learner / Licensed / Professional).
7. **Blocking:**
   - Ask for a reason (short list plus optional text, with an "also report" switch that feeds
     moderation).
   - On block: withdraw the talent's open applications on that producer's projects, decline
     pending bookings, and close threads.
   - The producer gets a **neutral** notice ("<name> is no longer available for <project>"). Telling
     someone they were blocked can put the person who blocked them at risk.
   - No producer → talent block, since producers can already decline and remove applicants.
8. **Animated icons are our own** (no Lordicon licence):
   - iOS uses SF Symbol effects;
   - Android and our custom SVGs use Reanimated.

   They play on tab select, tile select, empty states and success moments, and are off under
   Reduce Motion.
9. **Main pages with photos/video: mockups first.** The user picks before any code.
10. **The sheet's primary action is a filled pill in the brand colour.** iOS 26 guidance is to tint
    only the primary action; amber-coloured *text* on a light sheet would fail contrast, so it's a
    fill instead.
    - The confirm verb uses our existing primary button fill and label colour (the same as the
      app's main buttons, not a new style), at least 44pt.
    - Cancel stays plain text.
    - A destructive confirm is a red pill.
    - Disabled is a muted pill, never hidden.

    Built once in `SheetHeader`/`FormSheet`/`HeaderTextButton` and the shared send button, so all
    22 sheets change together.

## §1b Open

- ~~Waiting on text-free intro photos~~ — received 2026-12-11: mobile `docs/round-4/assets/intro-0{1,2,3}-*.jpg`
  (900×1600, 135–210 KB, no text). Use these; the older baked-text JPEGs are reference only.
- Notion headings with no details yet: "edit profile page (talent) — ta3delat" and "verification page
  for the producer account". A3 builds the producer verification page; the team's notes get folded
  in when they write them.

## §2 Workstreams

### A. Sign-up and accounts
- **A1 Existing email at sign-up** (backend + mobile). Decision 2. Tests:
  - existing email plus signup gives 409 and the code is still usable;
  - signing in with the same code then works;
  - the old name isn't overwritten;
  - new emails are unchanged.
- **A2 Producer sign-up rework** (backend + mobile + admin). Decision 4. That covers:
  - the account-type list seeded from the notes with their Arabic;
  - new ProducerProfile fields: accountGroup, accountType, contactName, jobTitle, about, social
    links;
  - a company-document verification kind;
  - the publish gate;
  - admin review showing the new fields and documents.
- **A3 Producer "Verification" page + notice routing.**
  - The page shows each check with its state, rejection reason and a resubmit action.
  - Approved/rejected notices open it for producers and Trust checks for talent, from both the
    push and the bell row.

### B. Lists (taxonomies)
- **B1 Talent types → 9:** Actor, Commercial Talent, Fashion/Editorial Modeling, Beauty Modeling,
  Fitness/Sports Modeling, Parts Modeling, Content creator/UGC, Voice acting, Extra.
  - VOICE_OVER is un-retired: its input coercion and its legacy-map entry are removed.
  - Modeling types are new values (Postgres `ADD VALUE`).
  - Updated: the category picker art, role builder, filters, saved searches, and decision 5's
    prompts.
  - No audio uploads come back.
- **B2 Skills → the notes' 12 groups (~415).**
  - An idempotent import through the migrate job bumps the revision, so phones refresh by ETag.
  - Codex drafts the Arabic in Egyptian colloquial per `docs/i18n/ar-eg-style.md`, and I review
    every label.
  - Includes the Voice Acting section, using the un-archived keys, and decision 6.
- **B3 Project types → 8 groups / 51 types**, admin-managed, including Voice & Audio Production. That
  means a table, the endpoint, admin CRUD, `Project.type` moving from enum to key, the grouped
  picker, and discovery and saved-search filters.

### C. Notifications
- **C1 App-icon count.**
  - Each push carries `badge` = unread bell + unread messages.
  - The app sets the count on open and clears it as things are read, including mark-all-read.
  - Android channel `showBadge`.
- **C2 "Notifications are off" tips.**
  - The first ask stays as is: our explainer on first arrival at Home, then iOS. I'll confirm it
    on device in the TestFlight pass.
  - Add one shared tip component whose button does the right thing: our explainer then iOS while
    iOS can still ask, otherwise **Open Settings**.
  - It appears at the moments it pays off:
    - top of the Notifications inbox;
    - the Settings → Notifications row, which shows "Off";
    - after a talent sends an application ("Get told the moment the producer replies");
    - after a producer submits a project ("Know when talent apply");
    - the Messages tab.
  - Limits: at most one tip per session, and each one can be dismissed for 30 days.
  - The status is re-checked whenever the app comes back to the foreground, so the tip disappears
    and the device registers as soon as notifications are switched on in Settings.

### D. Blocking
Decision 7. Backend:
- the block reason;
- the cascade (withdraw applications, decline pending bookings, close threads) in one transaction;
- the neutral notice and the moderation entry.

Mobile: the reason sheet and the confirmation copy. Tests cover each cascade branch.

### E. Look and feel
- **E1 Intro screens.**
  - Photos received 2026-12-11 and kept in mobile `docs/round-4/assets/` (text-free versions). They
    are 1080×1920 JPEGs, 200–560 KB.
  - **They have the English headline baked into the image.** Baked text can't switch to Arabic,
    VoiceOver can't read it, and it can't move clear of the notch and home bar on taller phones.
    So the headline is drawn live in our type, in amber, with the notes' EN and AR copy, and the
    photos are needed **without text**.
  - Asked the user for text-free exports. Until they arrive I build against these, and nothing
    ships with the baked text.
  - "Get Started" on slide 3 uses **our own primary button**, not the designer's amber pill (user,
    2026-12-11). It goes to the account-type choice, then sign-up.
  - Photos are compressed to WebP, about 150 KB each, and cover-fit so the sides crop on tall
    phones.
  - A dark gradient sits under the headline so the text passes contrast on the bright areas.
  - Swipe plus Skip. Shown until the first sign-in. Reduce Motion respected, RTL slide order.
- **E2 Main pages with photos and video.** Decision 9: mockups of talent Home, producer Home, the
  project page and a talent card.
- **E3 Animated icons.** Decision 8.
- **E4 Primary action in every bottom sheet.** Decision 10. This covers sheet confirm verbs and the
  send buttons. Every sheet gets checked in light, dark, EN and AR.
- **E5 Chat suggestions, redesigned.**
  - Fix the gap: hold the strip to its content height and sit it 8pt above the input bar.
  - Reply chips become one compact row attached to the input bar. They stay visible while the
    keyboard is open (today they hide exactly when you're about to type) and fade out once the user
    starts typing or has sent their first message.
  - Tapping a chip fills the input with the cursor at the end. It still never sends by itself.
  - Producer actions (Send offer…; Request tape was removed later, see SIMPLIFICATION.md) move into a **+** button inside the input bar. They
    stay reachable for the whole conversation, and the strip stays one clean row of replies.
  - Arabic wording review, RTL order, 44pt targets, and tests in `chat-quick-actions.test.ts`.

### F. Validation errors (best practice, app-wide)
- An error shows **under its field**, in words plus a red border and icon (never colour alone),
  with one message per field.
- **Timing:** a field is checked when the user leaves it, and its error clears as soon as the input
  becomes valid. Nobody gets an error mid-typing.
- **On submit with problems:** no toasts. Scroll to and focus the first bad field, and
  VoiceOver/TalkBack announce "2 fields need attention".
- Server errors are mapped back to their fields. Anything not tied to a field becomes **one** inline
  message directly above the primary button, in the page flow, so it never floats over it.
- **Toasts are for results only** (Saved, Undo, network failures):
  - one error toast at a time;
  - the toast host lifts above any bottom button bar, so it can never cover the primary action.
- Wizard **Continue stays enabled** and shows what's missing when pressed. It's only disabled on
  single-choice steps, where the missing choice is obvious.
- Built once (`useFormErrors`, `FieldError`, `FormMessage`, scroll-to-first-error, and zod/API
  issues → field map). Then convert the 14 `showErrors` screens, audit the 92 `showError` calls,
  and remove `showErrors`.

### G. Required project dates
- On the **Dates & location step**, shoot dates and the **application deadline** are both marked
  required and checked there with F's inline errors. No waiting until Review.
- Deadline rules:
  - not in the past;
  - on or before the first shoot day;
  - quick picks "1 week before shoot" / "3 days before shoot" / pick a date.
- The server refuses submit without a deadline (new `PROJECT_APPLY_DEADLINE_REQUIRED`) and enforces
  the same rules on create and update.
- The deadline hint copy is updated in EN and AR ("Optional… Leave empty…" goes).
- Live projects without a deadline: decision 5.

## §3 Order and PRs (merge only on the user's OK)

1. **Fixes:** A1, A3, C1, C2, G.
2. **Forms and sheets:** F, E4, E5.
3. **Lists:** B1, B2, B3 + admin screens.
4. **Producer sign-up:** A2. Builds on B3's list mechanism and F's form errors.
5. **Blocking:** D.
6. **Look:** E1 (photos), E3, then E2 once a mockup is picked.

Each set is a backend / mobile / admin PR trio as needed. Worktrees and a scratch DB, /verify before
every commit, and a code review before each PR.

## §4 Getting it onto phones

Backend and admin deploy from this machine (manual runbook). **Nearly all of this is mobile**, and
round 3 still isn't on TestFlight. Options:
- **(a)** Fix GitHub billing: `testflight.yml` works again.
- **(b)** EAS Build, recommended if billing stays stuck. The app is already linked to an EAS project
  (`app.json` → `extra.eas.projectId`). It builds iOS in Expo's cloud with no Mac and no GitHub
  Actions. It needs a one-time `eas login` and Apple credentials from the user, plus an `eas.json`
  from me.

## §4b Next set: sign-up rework + onboarding (owner, 2026-12-12) — backend plan

Owner's answers (2026-12-12): email first, with a check that tells the app whether the email already has
an account; one role per email; no role-mismatch flow (an existing email signs in with its own role);
**remove the Calendar entirely**; onboarding = intro photo screens (mobile only) **and** producer
sign-up screens; this set goes ahead of the old set 2 (F, E4, E5). Notion (relayed, not read here —
this session has no Notion access): producers verify the business (Commercial Registry certificate,
Tax ID, business license, the representative's ID, agency credentials if applicable); agencies set up
an organization with team members; flow = upload, automated checks, manual review; Verified badge
valid 12 months with a re-verification reminder; statuses Pending review / Approved / Expired; keep
only status and minimal metadata, delete raw documents per retention policy; onboarding needs role,
language (AR default, EN) and ToS/Privacy consent.

### Facts that shape it (backend main 7afbe1b)
- No endpoint says whether an email exists (`otp/request` always 204). New users are created as TALENT
  with no profile; the role is set later (`POST /auth/role`). `User.locale` defaults to `ar` and comes
  from `signup.consent.locale`. Legal versions are still `2026-07-27-placeholder`.
- There is **no mobile logout route** (refresh families are only revoked by admin logout).
- Calendar = `TalentUnavailableDay`, `/v1/talents/me/unavailable-days`, `ConflictService` and the
  `conflict` field on discover roles, booking detail, hub invitations (non-nullable) and invitations.
  The "busy flag on applicants" **does not exist** (only a stale comment). No notification, cron or
  admin metric uses it. Cairo calendar-day helpers (shoot end, apply deadline, hub, metrics) stay.
- Producer: `ProducerProfile` is 1:1 with a user, `companyType` is a free string limited to
  studio/agency/freelance/brand, `verified` is set on any approved producer kind and **never unset**.
  `Verification.expiresAt` is never written; no expiry job or reminder exists. Raw documents are
  already deleted at the first hourly retention run after a decision. Didit is talent-only. Submit
  requires `producer.verified`; admin approve doesn't check it. No organization/team concept exists.

### Workstreams (backend)
- **S2-A Sign-up rework.**
  - `POST /v1/auth/email-status` `{email}` → `{exists: boolean}`. `exists` = a finished account, a
    locked (deleted) account or an admin (those get their usual error after the code); half-made rows
    are `false` so they finish sign-up. Rate limits: per IP (AuthRateLimit scope, ~30/hour) plus a
    tight throttler burst limit; the enumeration trade-off is the owner's call, documented.
  - `signup` block gains `role` (TALENT|PRODUCER, + `accountType` as in `POST /auth/role`), optional
    for old builds, so the account is created with its role in one step.
  - Verify with a `signup` block on a finished account **signs in** (role from the account, nothing
    written, `isNewAccount: false`) instead of 409 `ACCOUNT_EXISTS` — no dead end if the check and the
    verify race. ACCOUNT_EXISTS stays listed for builds that map it.
  - The code email says which case it is: "Your ON-SET sign-in code" vs "Your code to create your
    ON-SET account" (EN/AR, Egyptian colloquial).
  - `POST /v1/auth/logout` `{refreshToken}` revokes the family (the app also clears the badge).
- **S2-B Producer sign-up and business verification.**
  - Account groups and types (Agency / Production company / Independent professional / Brand or
    direct client → the Notion types) as a shared code list with EN/AR labels; old
    studio/agency/freelance/brand mapped. ProducerProfile gains `accountGroup`, `accountType`,
    `contactName` + `jobTitle` (organizations), `about`, social links; phone stays on `PUT /me/phone`.
  - New verification kinds as needed (`TAX_ID`, `BUSINESS_LICENSE`, `AGENCY_CREDENTIALS`;
    `COMMERCIAL_REGISTRY` exists). The representative's ID and Independent professionals' ID go
    through Didit, extended to producers.
  - A business verification is one **case**: the required documents for the account's group are
    submitted together, checked automatically (type, size, completeness, Didit for the person) and
    reviewed together by admin. ProducerProfile carries the summary: `verificationStatus`
    (NOT_SUBMITTED / PENDING_REVIEW / APPROVED / REJECTED / EXPIRED), `verifiedAt`,
    `verificationExpiresAt` (= approval + 12 months).
  - Expiry cron: on expiry the badge goes off (`verified = false`); reminders 30 and 7 days before
    (new notification types, EN/AR). Retention stays "delete raw files right after the decision";
    keep only kind, status, dates and the reviewer's reference number.
  - Publish gate per answer to Q4.
  - Admin review endpoints extended for the case (the admin panel needs a follow-up PR).
- **S2-C Remove the Calendar.** Delete the availability module, routes, `ConflictService`,
  `TalentUnavailableDay` (migration drops the table), its enums/constants/seed/tests and the
  availability-only parts of `shared/scheduling/conflict.ts`. The `conflict` response fields are
  kept for one release as a constant "no conflict" value so the round-4 TestFlight app doesn't fail
  to parse the hub (its schema requires it), then removed.
- **S2-D Onboarding basics.** Language at sign-up (AR default) and consent are already supported;
  verify the contract covers them. Final ToS/Privacy versions are needed before launch.

Contract: `docs/round-4/SET2-CONTRACT.md`, written by the mobile session (ecc-mobile cb67ebd) and
copied here byte for byte. **Where it differs from the workstreams above, the contract wins**: the
route is `POST /v1/auth/email/status`; a verify with a `signup` block on a finished account keeps
answering 409 `ACCOUNT_EXISTS`; the role is still set with `POST /auth/role` (no `role` in the
`signup` block); no logout route; the producer kind is `entityType` COMPANY | INDIVIDUAL.

### Questions for the owner (2026-12-12)
1. The producer account types (the Notion list, 4 groups, with Arabic): please paste them here. Code
   list now (recommended) or admin-managed lists now (decision 3, more work)?
2. Required documents per group. Proposal: Production company and Brand = Commercial Registry +
   Tax ID + representative's ID (Didit); Agency = the same + agency credentials; Independent
   professional = national ID (Didit) only. Where does "business license" apply?
3. "Automated checks": file type/size/completeness + Didit for the person's ID (proposal). Anything
   more (OCR, government registry lookup)?
4. Publish gate: let producers submit while verification is pending and block only admin approval
   of the first project until verified (recommended), or keep today's "can't submit until verified"?
5. Expiry: badge off at 12 months, reminders 30 and 7 days before, live projects stay live, new
   submissions blocked until re-verified. OK?
6. Agency team members (several users per organization, invites, permissions) changes the account
   model. Separate set right after this one (recommended), with only the organization profile now?
7. Existing verified producers: keep them verified with expiry = their approval date + 12 months?
8. Final Terms and Privacy documents: ready? Consent records their version.

## §5 Status log
- 2026-12-11 — Notes read, code mapped, plan written.
- 2026-12-11 — User answers folded in: voice acting back without audio; keep Extra (my call);
  photos coming from the user. Added C2 tips, F, G and the E4/E5 redesigns. Waiting on the photos
  and a go.
- 2026-12-11 — User said go ("you may start now") and sent the text-free photos. Asked me to manage
  autocompact: keep this log current after every milestone so a compaction loses nothing.
  Set 1 (A1, A3, C1, C2, G) started. Conventions: one worktree + branch per workstream per repo
  (`.worktrees/r4-<ws>-api` / `-app`, branch `r4/<ws>`), integrated into `feat/production-round-4-set1`
  per repo → one PR per repo. Scratch DBs on the native cluster `localhost:5433` (`ecc_test_r4_<ws>`),
  redis DBs 11–14. Agent brief: `.planning/round4-agent-brief.md`.
- 2026-12-11 — User asked (mid-turn) whether this can run in the cloud so they can steer from the phone
  with the laptop closed; a claude-code-guide agent is checking the docs.
- 2026-12-11 — Set 1 agents launched in background (A1, A3, C1, C2, G), worktrees created off origin/main
  (backend 466c933, mobile afa25ed): `.worktrees/r4-{a1,a3,c1,g}-api`, `.worktrees/r4-{a1,a3,c1,c2,g}-app`,
  branch `r4/<ws>`. Redis DBs: a1=11, a3=12, c1=13, g=14. Agents commit only; I integrate, review, push, PR.
  A3 approach given: keep `/verify-producer` + `/verify-identity` route strings (old builds), make them
  status-first. C2: inbox + Settings tips always shown while off; "moment" tips 1/session, 30-day dismiss.
  G: validate deadline only when it or shootStart changes on update (legacy live projects stay editable).
- 2026-12-11 — Cloud answer (docs): an existing CLI session can't be pushed to the cloud (handoff is
  cloud→terminal only); `claude --cloud` starts a fresh session from a pushed GitHub branch, one repo,
  no context carried. Remote Control (phone) needs this laptop awake. Recommended to the user: keep the
  laptop awake with lid closed (systemd-inhibit lid-switch) and steer via Remote Control.
- 2026-12-11 — **Moved to the cloud** at the user's request (laptop can't stay on). Local agents stopped
  (no changes were lost; none had written anything), local r4/* worktrees removed. Plan, cloud agent
  brief, set-1 contract and handoff committed to `docs/round-4/` on `feat/production-round-4-set1` in
  backend and mobile (mobile also gets the clean intro photos in `docs/round-4/assets/`). One cloud
  session per repo runs set 1 and opens one PR per repo. **From here the status log of record is
  `docs/round-4/PLAN.md` on that branch**, not this file.
- 2026-12-11 — **Cloud backend session started** on `feat/production-round-4-set1` (69058fd). Postgres 16
  (localhost:5432) + Redis up; scratch DBs `ecc_test_r4_{base,a1,a3,c1,g,int}`, redis DBs a1=11, a3=12,
  c1=13, g=14, baseline=10. Baseline (main 466c933 + docs): typecheck ✓, lint ✓, unit 121 suites /
  1871 tests ✓, integration 32 suites / 267 tests ✓, so there are no pre-existing failures. Worktrees
  `/home/user/wt-{a1,a3,c1,g}` (branches `r4/<ws>`), one agent each, launched in parallel.
  **Blocker:** this container has no `origin` remote and its GitHub credential can't reach
  `on-set-app/ecc-backend` (token rejected; add_repo: no access). Commits stay local until access is fixed.
- 2026-12-11 — GitHub access resolved: repo attached to the session, `origin` added, remote branch
  matched local (69058fd), `origin/main` still 466c933. Status log pushed.
- 2026-12-11 — **A3 merged** (r4/a3: 3a090b4, 25f164c, b327088). `GET /v1/verifications/me` already had
  id/kind/status/createdAt(submitted)/reviewedAt(decided)/rejectionReason; no fields added. Owner view
  now nulls `rejectionReason` unless REJECTED and nulls `documentUrl` for legacy document kinds
  (FILM_SYNDICATE/COMMERCIAL_REGISTRY); admin surfaces keep raw values via `toReviewerVerificationView`.
  actionRoutes unchanged. Talent Didit state is reachable as a NATIONAL_ID row (provider DIDIT). Agent
  checks: unit 1885/1885, 9 verification integration specs 92/92 (full integration 271/271 at 25f164c).
- 2026-12-11 — **C1 merged** (r4/c1: a678bee, 3806116, b635ca2). `UnreadCountResult.badge` = unread bell
  rows except MESSAGE_RECEIVED + open threads with an unread message (messages counted once, by thread;
  reading a thread never marks MESSAGE_RECEIVED rows read). Every Expo push carries top-level `badge`
  (omitted if the count fails); batch path `sendMany`/`fanOutMany` = 1 token query + 2 grouped counts.
  No migration (EXPLAIN on 1.2M messages: index range probes, 16 ms for 200 users). 15s cache
  `unread:badge:<userId>` dropped on bell writes, thread mark-read and new message. Agent checks: unit
  1911/1911, full integration 276/276.
- 2026-12-11 — **G merged** (r4/g: 383f9f6, 0cf0b95). New codes PROJECT_APPLY_DEADLINE_{REQUIRED,PAST,
  AFTER_SHOOT} at **409** (= PROJECT_SHOOT_DATES_REQUIRED; contract text said "400/422", the matching
  rule wins). Cairo-day rules: submit REQUIRED→PAST→AFTER_SHOOT; create/reopen only if sent; update only
  when deadline or shootStart moves (by Cairo day), REQUIRED only if a live project clears it.
  Auto-close fixed: the app sends `YYYY-MM-DDT00:00:00.000Z` (verified in mobile DateField), which was
  closing applications at 02:00 Cairo on the deadline day; now open through the whole Cairo day (sweep,
  open-role predicate, apply gate, reopen, hub, saved-call reminder). Shared DTO drops the time-based
  deadline refines. Agent checks: unit 1938/1938, full integration 285/285.
- 2026-12-11 — **A1 merged** (r4/a1: e674f67, bca9caa, d79d323). Signup on a *finished* account (not
  deleted, role TALENT/PRODUCER, live profile of that role; `roleConfirmedAt` not required) → 409
  `ACCOUNT_EXISTS {role}` after a correct code; code not consumed, account untouched; `OtpService.release`
  hands back the attempt so the same-code retry works even at the cap (SIGNUP_REQUIRED too). Half-made
  rows, admins, deleted accounts unchanged.
  **Integrated checks** (all four merged, 1e8a06b): typecheck ✓, lint ✓, build ✓, unit 128 suites /
  2012 ✓, integration 35 suites / 309 — runs 1–2 ✓, run 3 one failure in the pre-existing
  `email-otp` "per-email limit atomically under 20 parallel requests" (out-of-order `now` vs the
  cooldown upsert at cooldown 0; 0/25 isolated on baseline). Test now asserts the limit itself;
  email-otp spec 10/10 ✓ after. Next: full re-run, independent review.
- 2026-12-11 — **Independent review** (fresh agent, diff + contract only) re-ran everything green (unit
  2012, integration 309). A1/A3/G: nothing serious (G Cairo/DST probed). C1 findings being fixed on
  r4/c1: push badge can trail the endpoint by one when the same event creates/closes a thread
  (concurrent listeners; confirmed by probe); `sendMany` drops the batch on a locale-query failure;
  per-token/chunk isolation in batched fan-out; badge failure 500s unread-count; SYSTEM line / thread
  close don't drop the badge cache. Owner decisions for the PR: round-3 iOS builds will show a badge
  they never clear (no app version on DeviceToken); admin approve doesn't re-check the deadline; booking
  events count on both bell and thread; deadline codes are 409 (contract text contradicts itself).
- 2026-12-11 — **C1 review fixes merged** (r4/c1: 8822f7c, a6c7cf0, d0a4652, 3509127; merge cf1fb80).
  Push badge now counted after every listener of the event settles (AsyncLocalStorage scope in
  `emitSettled`, `afterEventSettled`); sendMany locale fallback; per-token/chunk isolation; unread-count
  falls back to `badge = unreadCount` if the badge query fails; badge cache dropped on SYSTEM lines and
  every thread open/close. **Final checks:** typecheck ✓, lint ✓, build ✓, unit 128 suites / 2030 ✓,
  integration 35 suites / 311 ✓ ×3 consecutive runs. Next: open the PR.
- 2026-12-11 — **PR opened:** https://github.com/on-set-app/ecc-backend/pull/15 (`feat: production round 4 —
  set 1 (backend)`, feat/production-round-4-set1 → main, not merged). Scratch DBs dropped, r4/* worktrees
  and local sub-branches removed (they were never pushed; all their commits are in this branch).
- 2026-12-11 — **Owner (PO) answers to the PR #15 questions:**
  1. *Old builds keep a stale icon number* — accepted, no code change. Round 3 never reached phones;
     testers move to the round-4 build. Deploy the C1 backend together with (not before) the round-4
     TestFlight build, and tell testers to update. No app-version gating.
  2. *One event counting twice (bell row + thread SYSTEM line)* — not accepted: one event counts once.
     A thread counts toward `badge` only for an unread USER message from the other person; SYSTEM lines
     no longer count (their events already count via the bell row). Being built on r4/po-badge.
  3. *Admin approve after the deadline day* — never publish a call talent can't apply to. First publish
     (`firstPublishedAt` null) runs the submit deadline rules (REQUIRED/PAST/AFTER_SHOOT, 409) with a
     moderator-facing detail; re-approval of an already-published (legacy) project is not gated.
     Being built on r4/po-approve.
  4. *Status of the deadline codes* — 409 confirmed; SET1-CONTRACT.md §G corrected here. The mobile
     copy of the contract needs the same one-line edit (clients key on `code`, so no mobile behaviour
     change).
- 2026-12-11 — **Owner decisions built and merged:** r4/po-approve (fa13777: first approval re-runs the
  submit deadline rules, 409 with moderator detail; re-approval not gated) and r4/po-badge (f009cbc,
  8cd45f6: badge threads count only unread USER messages from the other person; SYSTEM lines count via
  their bell row). **Final checks** (48360be): typecheck ✓, lint ✓, build ✓, unit 129 suites / 2042 ✓,
  integration 35 suites / 317 ✓ ×3. User (via another session, with Allow): merge PR #15 once CI passes
  on the final commit and watch the deploy (deploy.yml runs on push to main); TestFlight is left to the
  mobile session (mobile PR #18 → round-4 build).
- 2026-12-11 — **Backend set 1 merged and deployed.** PR #15 merged at the user's request (via another
  session, with Allow) after CI passed on 9d164e1 → main 7afbe1b. deploy.yml run 48875311124: changes ✓,
  ci/test ✓, ci/image ✓, Deploy API to Cloud Run ✓ (migrate job, health-gated rollout; no new
  migrations), proxy Worker skipped (unchanged). Live API not probed from the cloud session (host not in
  its network allowlist). TestFlight left to the mobile session (mobile PR #18 → round-4 build).
- 2026-12-11 — **User feedback on round 4** (via another session, with Allow): some requirements were
  missed (e.g. the onboarding screens); the existing-email sign-up UX is poor and must follow good
  practice for talent and producers; the Calendar feature is not needed for now; read the Notion doc
  carefully and ask planning questions. The backend cloud session **can't reach Notion** (no connector;
  host blocked). Proposed sign-up rework and questions sent back; waiting on Notion access + answers.
- 2026-12-12 — Owner answered the planning questions (relayed with Allow): email check, one role per
  email, no mismatch flow, remove Calendar entirely, onboarding = intro photos + producer sign-up, this
  set before old set 2. Backend facts mapped; backend plan + 8 questions written to §4b.
- 2026-12-12 — **Owner answers to the set-2 questions** (relayed with Allow, "go with your picks"):
  1. Producer account types: a code list now, four groups — production company, brand, agency,
     independent professional (EN/AR labels).
  2. Documents: production company and brand = Commercial Registry + Tax ID + representative's ID,
     all required; agency = the same, agency credentials optional; business licence optional for any
     company; independent professional = national ID only. *(Superseded 2026-12-17: only the ID is
     required; see the status log of that date.)*
  3. Automated checks: file type, size and completeness, plus Didit for the person's ID. No OCR or
     registry lookup.
  4. Producers can submit their first project while verification is pending; only approval (going
     live) is blocked.
  5. At 12 months the badge goes off, live projects stay live, new projects are blocked until
     re-verified.
  6. Agency team members are a separate set right after this one; only the organisation profile now.
  7. Existing verified producers stay verified until their approval date + 12 months.
  8. Final Terms/Privacy not ready; keep the placeholders.
  Contract: the mobile session's `SET2-CONTRACT.md` (ecc-mobile cb67ebd), copied here byte for byte;
  it supersedes §4b where they differ. Backend ships it as **two PRs**: PR A = Part 1 (email-first
  sign-up) + Calendar removal, on `feat/production-round-4-set2` (mobile PR 1 needs it); PR B =
  Part 2 (producer verification, the draft), on `feat/production-round-4-set2-producer`, stacked on
  PR A, so Part 2's names can be confirmed before it reaches TestFlight producers.
- 2026-12-12 — **S2-C merged into feat/production-round-4-set2** (056d573): availability module and
  `/v1/talents/me/unavailable-days` removed (404), conflict checks gone, `TalentUnavailableDay` dropped
  (migration `20261212100000_r4s2_drop_calendar`, data loss by design). `conflict` stays one release:
  `null` on discover role, booking and invitation; `{status:"NONE",items:[]}` on hub invitations.
  Worktree checks: typecheck/lint/build ✓, unit 128 suites / 1984 ✓ (58 calendar tests removed),
  integration 36 suites / 323 ✓ (new calendar-removed.spec.ts). S2-A and S2-B still running.
- 2026-12-12 — **S2-A merged into feat/production-round-4-set2** (ec20b2d): `POST /v1/auth/email/status`
  (`{exists}`; finished account or admin; 30/h per IP, 10/h per email, 429 `OTP_TOO_MANY_ATTEMPTS`
  like `otp/request`); a `SIGNUP_REQUIRED` code stays usable until answer + 15 min (cap issue + 30 min);
  half-made rows now get `SIGNUP_REQUIRED` (was: signed in) and finish sign-up on the same row;
  "create your account" code email for addresses without an account. **Integrated checks** (A + C):
  typecheck ✓, lint ✓, build ✓, unit 128 suites / 2033 ✓, integration 37 suites / 367 ✓.
  Independent review of PR A running; S2-B still running.
- 2026-12-12 — **Independent review of PR A** (e501e8e): fixes under way on r4s2/fix — keep
  `TalentUnavailableDay` this release and drop it next (the migrate job runs before the traffic switch,
  so the old revision would 500 on discovery/hub/invitation/booking), IPv6 /64 rate-limit buckets,
  hourly sweep of stale `AuthRateLimit` rows, half-made re-signup writes the typed name and locale, env
  check for the code hold, old-schema parse test. Accepted as is: email/status timing between "no row"
  and "row" (rate limited, both `false`); calendar routes 404 for the old build (owner chose removal).
- 2026-12-12 — **S2-B done on r4s2/b** (511fa0a, cef2da2): producer `entityType`, four new kinds
  (`TAX_ID` + `taxIdNumber`, `REPRESENTATIVE_ID`, `BUSINESS_LICENSE`, `AGENCY_CREDENTIALS`),
  `GET /v1/verifications/me/summary`, grant/renew on a full required set, 12-month expiry cron with 30/7-day
  reminders, first-publish approve gated with 409 `PRODUCER_VERIFICATION_REQUIRED`, Didit for individual
  producers (pass → admin review), Q7 backfill. Worktree checks: typecheck/lint/build ✓, unit 132 suites /
  2153 ✓, integration 37 suites / 343 ✓. Independent review running.
- 2026-12-12 — **PR A review fixes merged** (d5bb6bf, 6b9e274): `TalentUnavailableDay` kept one more
  release (no migration in PR A; drop next release), IPv6 /64 auth buckets, `auth-rate-limit-sweep` cron
  at `55 * * * *` (needs `tofu apply`), half-made re-signup writes name + locale, env check for the code
  hold, frozen old-schema parse test. **Final PR A checks** (6b9e274): typecheck ✓, lint ✓, build ✓,
  unit 130 suites / 2085 ✓, integration 38 suites / 377 ✓ ×3. PR A opened to main (not merged).
- 2026-12-12 — **PR A = #16** (feat/production-round-4-set2 → main, not merged); CI ✓ (test, image) on
  a4b1acc. **PR B branch** feat/production-round-4-set2-producer = PR A + r4s2/b (50a545f; cron list
  conflict resolved: expiry :25, sweep :55). Integrated checks: typecheck ✓, lint ✓, build ✓, unit
  133 suites / 2196 ✓, integration 40 suites / 403 ✓; CI test ✓. **Independent review of PR B**: fixes
  under way on r4s2/bfix — no personal ID number on the public card, no producer approval on a sandbox
  Didit pass, admin reject vs Didit webhook race, approvals older than 90 days don't count, entityType
  follows the account group (and grandfathered badges survive a group change and back), EXPIRED only
  after the end date, renewal progress in `missingKinds`, superseded rows expired, old-revision
  approvals normalised, reminder/renewal race, one upload per row. Checked: the mobile app doesn't
  runtime-validate responses, so new notification types/kinds don't break the round-4 build.
- 2026-12-12 — **PR A (#16) merged and deployed** at the user's request ("merge pr and continue", relayed by
  another session) after CI passed on a4b1acc → main bbaf44c. deploy.yml run 48992760823: changes ✓,
  ci/test ✓, ci/image ✓, Deploy API to Cloud Run ✓ (no migrations in PR A), proxy Worker skipped. Live API
  not probed from the cloud session (host not in its allowlist). Still to do outside CI: `tofu apply` for
  the new `auth-rate-limit-sweep` Cloud Scheduler job. PR B continues on
  feat/production-round-4-set2-producer (review fixes running).
- 2026-12-12 — **PR B review fixes merged** (ed9161e, 40762cb): two rounds — personal ID numbers off
  the public card, no producer approval on a sandbox Didit pass, reject vs webhook race, 90-day approval
  window (stale rows closed by the cron), entityType follows the account group + `verifiedEntityType`,
  EXPIRED only after the end, renewal hints and renewal notice wording, superseded rows expired,
  rollout-window dating and entityType drift handled by the cron, reminder/renewal race, one upload per
  row, 20 s lock-transaction timeout. **Final PR B checks** (40762cb): typecheck ✓, lint ✓, build ✓,
  unit 134 suites / 2246 ✓, integration 40 suites / 416 ✓ ×3, migrate diff empty. PR B opened to main
  (not merged; deploy with the mobile PR 2 build).
- 2026-12-12 — **Owner answers on PR B** (relayed, "go with your picks"): producers verified before set 2
  keep the badge until their **latest** approval + 12 months (as built); merge and deploy PR B (#17)
  **once the mobile PR 2 build is ready** — wait for that word, don't merge before. PR B's final names
  go to the mobile session through the relaying session. `tofu apply` for the scheduler jobs is still
  to be run by someone with infra access.
- 2026-12-13 — **Mobile PR 2 = ecc-mobile #20** (user, with Allow): merge and deploy PR B (#17) once its
  Android native build (ecc-mobile run 49124224262) passes. Mobile questions answered: "already in
  review" (`VERIFICATION_PENDING_EXISTS`) is **per kind** for producers (NATIONAL_ID and PASSPORT shared
  one until 2026-12-17), per account for talent only; the tax number now also drops a minus sign, the dashes U+2010–2015
  and direction marks before the 9-digit check, same rule as the app. Checks: typecheck ✓, lint ✓,
  build ✓, unit 134 suites / 2255 ✓, integration 40 suites / 416 ✓.
- 2026-12-13 — **PR B (#17) merged and deployed** at the user's request (with Allow) once mobile PR 2's
  Android build (ecc-mobile run 49124224262 on bcbe9e6) passed and CI passed on 510e618 (an earlier push
  failed CI only on Prettier formatting of the tax-number spec; fixed) → main e6676d0. deploy.yml run
  49127838283: changes ✓, ci/test ✓, ci/image ✓, Deploy API to Cloud Run ✓ (migration
  `20261212110000_r4s2_producer_verification` applied by the Cloud Run job, health gate ✓, traffic
  switched), proxy Worker skipped. Live API not probed from the cloud session. Still outside CI: `tofu
  apply` for `producer-verification-expiry` and `auth-rate-limit-sweep`; admin-panel follow-up; next
  release drops `TalentUnavailableDay` and the deprecated `conflict` fields.
- 2026-12-16 — **Set 3 started** (user, with Allow): talent types → 9, skills → 12 groups, admin-managed
  project types (8 groups / 51) and producer account types, blocking with reason + cascade + neutral
  notice, producer sign-up extras; backend and admin, driven by subagents. Contract: the mobile
  session drafted `docs/round-4/SET3-CONTRACT.md` at the same time (ecc-mobile PR #26, 2f892c3); it is
  copied here byte for byte and the backend's own draft is withdrawn. Backend names and corrections are in
  `docs/round-4/SET3-BACKEND-ANSWERS.md` (sent through the relaying session). **Merging to main deploys** in both repos (ecc-backend runs the migrate job), and
  the user said not to deploy or run production migrations, so green PRs merge into the integration
  branches `feat/production-round-4-set3` (backend and admin); merging those to main is the deploy step,
  on the user's word. **Blocked:** the list contents (12 skill groups / ~415 skills, 51 project types,
  29 producer account types) are only in the Notion notes, which this session can't open; asked for them
  to be pasted. Machinery and provisional content go ahead; content lands in its own PRs. Referral
  program (another session): no open PRs in ecc-backend, ecc-mobile or ecc-admin as of today.
- 2026-12-16 — **Owner: block reasons** (relayed, with Allow): the seven reasons UNPROFESSIONAL, HARASSMENT,
  SCAM, PAYMENT, UNSAFE, NOT_INTERESTED, OTHER (Other needs a note) replace the draft's six; HARASSMENT and
  UNSAFE reports are high priority. Folded into SET3-CONTRACT.md §4.1/§4.3 and the answers file. The other
  four contract questions: build to the draft's proposals until the owner says otherwise.
- 2026-12-16 — **Set 3 progress.** PRs into the integration branches (no merge to main, no deploy):
  - ecc-admin **#5** (set-2 producer verification follow-ups: queue grouped by producer, entity type and
    summary, new kind labels, back side, tax number, Didit approve guard, no reference number on personal
    IDs, 409 PRODUCER_VERIFICATION_REQUIRED on project approve; review fixes: reviewer credit, live drawer
    + Refresh, project review invalidation, paging and TZ-safe tests) — CI ✓, **merged** into admin
    `feat/production-round-4-set3` (710c4a2). Admin main untouched (68b23de).
  - ecc-backend **#18** talent types → 9 (review: no bugs; fixing one-time prompt persistence and a
    non-nullable blurb), **#19** skill scales + import tooling, **#20** blocking, **#21** producer account
    types + sign-up extras — open, in review. Project types (W2) still building.
  - Mobile ask (relayed): `TalentSearchRow.reel: { durationSec: number | null } | null`, after #18.
- 2026-12-16 (evening) — **Set 3 backend merges into the integration branch** (CI green on each PR head; no
  merge to main, no deploy; backend main still e6676d0):
  - **#18** talent types → 9 (f100377).
  - **#20** blocking: the owner's 7 reasons, cascade, neutral notice; review fixes: `FOR NO KEY UPDATE` lock and one
    retry on a deadlock or serialization failure; a matched open report is raised to the block reason's priority
    (9b70ea2).
  - **#24** `TalentSearchRow.reel` (mobile ask; 299584f).
  - **#21** producer account types and sign-up extras; review fixes: one resolved entity type for contact fields, the
    backfill repairs mismatched groups, no-op edits don't bump, key-collision suffixing (948d7e6).
  - **#25** `GET /v1/discover/roles?projectId=` for the talent Project page (mobile ask, owner-approved; not a
    saved-search facet) (673eefa).
  - **#19** skill scales and import tooling (97c84e6). Its migration was renamed to `20261216121000_r4s3_skill_level_scales`
    because the referral PR adds `20261216120000_referral_program`. Deploy order is enforced in code
    (`LAST_SHIPPED_MIGRATION`), so **skills content goes to main in a later deploy than set 3's code**.
  - Still open: **#22** project types (review fixes: re-review legacy fallback, trigger `FOR SHARE`, a content import path,
    key suffixing).
  - **Referral program** is now open against main: backend #23, admin #6, mobile #33/#34. A trial merge of backend #23
    into the set-3 branch gives 8 trivial "both added a line" conflicts (notification enum, templates and priority;
    talent controller and module deps). Admin #6 merges cleanly with the admin set-3 branch. Whichever reaches main
    second needs a small merge. Backend follow-up #9 (Didit guard codes) waits for #23, because both edit the same decide path.
  - Admin set-3 screens, part A (talent types, block reports and blocks list, producer types editor and fields), are in
    progress on `feat/r4s3-admin-lists`.
- 2026-12-16 (late) — **Owner: no new lists** (relayed, with Allow). Today's skills list stays as it is,
  and the lists are managed from the admin panel. The list contents are no longer a blocker.
  - **Skills:** production keeps its taxonomy; the only change is the voice-skill un-archive (set-3
    decision). The import tooling stays dormant, so set 3 is **one deploy**.
  - **Project types:** start as today's 8 in one group, `general`, which admins rebuild in the editor.
  - **Producer account types:** start as the four group defaults, and admins add more.
  - **Merged since the last entry:**
    - ecc-admin **#7** (part A screens, review fixes; 26a92bb);
    - ecc-backend **#26** (reports `source` filter; block rows keep `cascade` and `reportId`; 9973b29).
  - **Next:** #22 project types, then admin part B (skills scale picker, the #26 fields, the project types editor).
- 2026-12-16 (night) — **Set 3 complete on the round-4 branches: ready to deploy on the owner's word.** Nothing is
  on main and nothing is deployed.
  - **Merged since the last entry:**
    - ecc-backend **#22** project types (fdae178);
    - ecc-backend **#27** `GET /v1/admin/reports/:id` for linked reports (6e25711). It merged with the CI `image`
      job red: Docker Hub refused GitHub's runners (429, then auth errors) while pulling buildkit, before the
      build read the repo. Its `test` job was green, and the owner approved the merge;
    - ecc-admin **#8** part B: level scale picker, report source filter, direct linked-report read, block
      outcome columns (dca6cf3);
    - ecc-admin **#9** part C: the project types editor and typeKey labels on project review (014562d). An
      independent review's three findings were fixed, each with a test.
  - **Tips:** backend `feat/production-round-4-set3` 6e25711; admin `feat/production-round-4-set3` 014562d.
    Mains are untouched (backend e6676d0, admin 68b23de).
  - **Checks at the tips:**

    | Repo | Check | Result |
    |---|---|---|
    | Backend | typecheck, lint, prettier, build | pass |
    | Backend | unit | 172 suites / 2744 tests |
    | Backend | integration (fresh DB) | 62 / 587 |
    | Backend | migrate diff | "-- This is an empty migration." |
    | Admin | tsc, lint | pass |
    | Admin | vitest | 77 files / 533 tests |
    | Admin | build | pass, 17 pages |
    | Admin | shared files | byte-identical to the backend's `src/shared` |
  - **Dropped:** the post-deploy smoke and test-account purge scripts. The owner cancelled the end-to-end test;
    nothing was written or pushed.
  - **Deploy notes (one deploy, backend and admin together):**
    1. **Merge order:** merge the backend round-4 branch to main first. That runs the migrate job with the six set-3
       migrations (20261216100000 … 150000) before the Cloud Run rollout. Then merge the admin round-4 branch to main.
    2. **Referral:** backend #23 and admin #6 now target the round-4 branches.
       - Backend #23 merges cleanly with the backend tip. Its CI `test` job failed on the same Docker Hub outage
         (service container pull).
       - Admin #6 now conflicts with the admin tip, but only in the `navItems.tsx` Configure line. Keep Producer
         types, Project types and Referrals.
       - The referral session owns both PRs. They must merge into the round-4 branches before the deploy if
         referral ships with its switch off.
    3. **Docker Hub:** the deploy's `docker build` pulls `node:22-bookworm-slim` from Docker Hub. If the outage
       persists, the deploy fails at the build step, before anything ships. Retry once Docker Hub recovers.
    4. **Still pending from set 2:** `tofu apply` for the scheduler jobs.
    5. **After the deploy:** add the shipped migration to `LAST_SHIPPED_MIGRATION` and
       `SHIPPED_PROJECT_TYPE_MIGRATIONS`, so the dormant import tooling knows what shipped.
  - **Deferred:** backend follow-up #9 (Didit guard error codes, admin kind `deletedAt` filter, `hasBackDocument`),
    until referral #23 merges, because both edit the verification decide path.
- 2026-12-17 — **Set 3 + referral deployed** (main f09b6bd; migrations through `20261216200000_referral_program`
  ran in production). Two follow-up PRs to main, open and not merged (merging deploys):
  - **#29** records what shipped: `LAST_SHIPPED_MIGRATION` → `20261216200000_referral_program`;
    `SHIPPED_PROJECT_TYPE_MIGRATIONS` gets `20261216110000_project_types` with its sha256.
  - **#31** the planned next-release cleanup: migration `20261217100000_drop_talent_unavailable_day` drops
    `TalentUnavailableDay` and the schema loses the model and the `TalentProfile.unavailableDays` back-relation.
    The revision in production never reads it; `calendar-removed.spec.ts` now pins that the table is gone.
  - **Kept: the deprecated `conflict` fields.** Mobile main (1258090) still reads them on all four views:
    discover role (`RoleRequirements`, role detail), booking (detail, accept sheet), invitation (Applications
    tab), and the hub card, whose mobile schema still requires `HubInvitation.conflict`. They go once the app
    stops reading them and that build is on phones. Admin main (2fbb08d) only mirrors the deprecated enums.
  - `tofu apply` from set 2 is done: the owner's `gcloud scheduler jobs list` shows `cron-auth-rate-limit-sweep`
    and `cron-producer-verification-expiry` enabled in `on-set-prod`.
- 2026-12-17 — **Owner decision: a producer needs only the national ID** (branch `feat/r4-producer-id-only`
  in backend and admin; not merged).
  - **Rule.** A company needs the representative's ID (`REPRESENTATIVE_ID`). An individual needs the
    national ID (`NATIONAL_ID`). Everything else is optional: the Commercial Registry, Tax ID, business
    license and agency credentials for a company, and the passport for an individual.
    - The table is `PRODUCER_REQUIRED_KINDS` / `PRODUCER_OPTIONAL_KINDS` in `src/shared/enums`.
    - An optional document can be filed, reviewed and re-filed as before (`TAX_ID` still needs
      `taxIdNumber`). Approving it never grants, renews or moves the dates. Rejecting it never makes the
      summary REJECTED.
    - "Already approved" applies only to the required ID.
    - `summary.missingKinds` is now at most the one ID: `["REPRESENTATIVE_ID"]` or `["NATIONAL_ID"]`. This
      holds before filing, while pending, after rejection and once an approval has ended (EXPIRED).
  - **Passport.** The owner decided a passport no longer counts for a producer.
    - An individual approved on a passport under the old rule keeps the badge until it ends. Renewing it
      needs a national ID.
    - The expiry sweep no longer closes approved passports as stale.
    - A grant supersedes only an old national ID, never the passport.
    - A pending passport no longer blocks a pending national ID: the pending slot is per kind. This also
      means a passport no longer blocks the Didit check, which always files `NATIONAL_ID`.
    - Talent is unchanged: a talent's passport still verifies the talent.
  - **Transition.** A new step in the hourly expiry sweep, `grantCompletedSets`, runs after the entity-type
    fix and before lapses.
    - It grants producers who are not verified but already hold an approved ID that counts. Typically
      this is a company whose representative's ID was approved while the registry or tax card was still
      pending.
    - Each user is checked under the verification lock with the same policy as an approval (`decideRecompute`),
      so it adds no rule and never grants twice. It is bounded per run.
    - Each grant sends the ordinary "Verification approved" notice for the ID row. The summary log line now
      counts "granted".
  - **Ships with mobile in the same release.** No code ties the two together. Mobile reads `missingKinds`
    and shows the registry, tax card and passport as optional. Both go out together.
  - **Docs.** `SET2-CONTRACT.md` §2.2, §2.3 and the owner-decisions list now state the rule. §1.4 now says
    the intro photos show on a signed-out launch until Skip / Get Started, matching mobile #43.
