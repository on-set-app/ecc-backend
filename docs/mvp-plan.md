# Egyptian Casting Platform — MVP Plan & Backlog

**Scope:** Pre-launch MVP targeting Egypt market. Simpler than Backstage. **No payment gateway** (coordination-only; payments happen off-platform). Mobile-first, Arabic-first with RTL. Liquid Glass design system.

**Stack:**
- **Backend:** NestJS (REST + WebSocket for chat), PostgreSQL, Prisma ORM, Redis (cache + queues), BullMQ, S3/R2 for media
- **Mobile:** React Native + Expo (managed → bare if native needed), Expo Router, Zustand (client state), TanStack Query (server state), i18next (AR/EN RTL)
- **Infra:** Supabase/RDS Postgres, Cloudflare R2, Expo EAS, Sentry

---

## 1. Market Research Summary (Backstage / Mixfame)

**Copy for MVP (marketplace liquidity + trust):**
- Two-sided onboarding split (Talent vs Producer) with distinct flows
- Nested Project → Roles structure (one project can have N roles)
- Filter-driven talent search with dialect/language as first-class filter
- Moderation queue for first-time producer posts (manual admin approval)
- CD-initiates-first messaging rule (talent cannot cold message)
- Profile completeness gate: talent must reach a threshold before applying
- Bilingual post rendering (AR/EN on the same listing)
- Paid/Unpaid prominently badged on role card
- Free registration, discovery-first feed (fits no-payment MVP)
- City-level location (Cairo, Giza, Alexandria, Mansoura, etc.)

**Skip for MVP (defer to post-launch):**
- Agent/roster B2B tooling
- Self-tape "sides" delivery (use free-form video upload instead; a self-tape flow was built later and removed again, docs/round-4/SIMPLIFICATION.md)
- In-app audition scheduling calendar (defer; handoff to WhatsApp-style coordination)
- Union/syndicate enforcement
- Paid ID-check as a service
- Booking contracts / e-signatures
- Commission, subscriptions, featured placements

**Egypt-specific must-haves:**
- Arabic dialect filter (Egyptian, Levantine, Khaleeji, MSA)
- AR push notifications
- RTL mirroring across all screens
- Egypt governorate/city taxonomy
- Expanded category set: Actors, Models, Extras, Voice-Over, Dancers, Singers, TV Presenters, Promoters

---

## 2. Personas (MVP)

| Role | Onboarding Goal | MVP Actions |
|------|-----------------|-------------|
| Talent | Complete profile → unlock applications | Create profile, upload photos/reel, apply to roles, message (reactive), track applications |
| Producer / Casting Director | Post first project → admin approval | Create project + roles, search/browse talent, shortlist, message, issue booking confirmation |
| Admin | Keep marketplace safe | Approve first-time producer posts, verify documents, handle reports |

---

## 3. Data Model (Prisma draft)

```prisma
enum UserRole { TALENT PRODUCER ADMIN }
enum Gender { MALE FEMALE OTHER }
enum VerificationStatus { PENDING APPROVED REJECTED EXPIRED }
enum ProjectStatus { DRAFT PENDING_REVIEW PUBLISHED CLOSED REJECTED }
enum ApplicationStatus { SUBMITTED SHORTLISTED REJECTED BOOKED WITHDRAWN }
enum TalentCategory { ACTOR MODEL EXTRA VOICE_OVER DANCER SINGER PRESENTER PROMOTER }
enum Dialect { EGYPTIAN LEVANTINE KHALEEJI MSA OTHER }
enum ProjectType { FILM TV COMMERCIAL SOCIAL EVENT MUSIC_VIDEO WEB }
enum PayStatus { PAID UNPAID DEFERRED }
enum ProfileVisibility { PUBLIC APPLICATIONS_ONLY HIDDEN }
enum LocationPrecision { CITY GOVERNORATE }

model User {
  id            String   @id @default(cuid())
  phone         String?  @unique      // Egypt phone OTP primary
  email         String?  @unique
  passwordHash  String?
  role          UserRole
  locale        String   @default("ar")
  createdAt     DateTime @default(now())
  talentProfile   TalentProfile?
  producerProfile ProducerProfile?
  verifications   Verification[]
  sentMessages    Message[]      @relation("from")
  receivedMessages Message[]     @relation("to")
}

model TalentProfile {
  id           String   @id @default(cuid())
  userId       String   @unique
  user         User     @relation(fields: [userId], references: [id])
  displayName  String
  bio          String?
  categories   TalentCategory[]
  gender       Gender
  dob          DateTime           // never exposed in API; derive age
  city         String
  governorate  String
  heightCm     Int?
  languages    String[]
  dialects     Dialect[]
  skills       String[]
  openToTravel Boolean            @default(false)
  mediaAssets  MediaAsset[]
  completeness Int                @default(0)      // 0-100, computed
  lastActiveAt DateTime           @default(now())

  // Privacy controls
  visibility         ProfileVisibility @default(PUBLIC)
  hideAge            Boolean           @default(false)  // show age range bucket only
  locationPrecision  LocationPrecision @default(CITY)   // CITY or governorate-only
  blockedProducers   String[]                           // producer userIds blocked from seeing profile

  // Minor safeguards (age < 18 at creation)
  isMinor               Boolean   @default(false)
  guardianName          String?
  guardianPhone         String?
  guardianConsentUrl    String?   // signed document
  guardianConsentStatus VerificationStatus? // PENDING/APPROVED before profile becomes searchable

  applications Application[]
  createdAt    DateTime @default(now())

  @@index([gender, governorate, visibility])
  @@index([lastActiveAt])
}

model ProducerProfile {
  id            String   @id @default(cuid())
  userId        String   @unique
  user          User     @relation(fields: [userId], references: [id])
  companyName   String
  companyType   String   // studio, agency, freelance, brand
  city          String
  governorate   String
  website       String?
  projects      Project[]
  createdAt     DateTime @default(now())
}

model Project {
  id             String         @id @default(cuid())
  producerId     String
  producer       ProducerProfile @relation(fields: [producerId], references: [id])
  titleAr        String
  titleEn        String?
  type           ProjectType
  descriptionAr  String
  descriptionEn  String?
  shootStart     DateTime?
  shootEnd       DateTime?
  city           String
  governorate    String
  status         ProjectStatus  @default(DRAFT)
  moderatedAt    DateTime?
  moderatedBy    String?
  roles          Role[]
  createdAt      DateTime       @default(now())
}

model Role {
  id             String      @id @default(cuid())
  projectId      String
  project        Project     @relation(fields: [projectId], references: [id])
  titleAr        String
  titleEn        String?
  headcount      Int         @default(1)
  gender         Gender?
  ageMin         Int?
  ageMax         Int?
  category       TalentCategory
  requiredSkills String[]
  dialects       Dialect[]
  payStatus      PayStatus
  payAmountEgp   Int?         // display only; no platform payment
  descriptionAr  String
  descriptionEn  String?
  applications   Application[]
}

model Application {
  id         String            @id @default(cuid())
  roleId     String
  role       Role              @relation(fields: [roleId], references: [id])
  talentId   String
  talent     TalentProfile     @relation(fields: [talentId], references: [id])
  note       String?
  selectedMediaIds String[]
  status     ApplicationStatus @default(SUBMITTED)
  createdAt  DateTime          @default(now())
  @@unique([roleId, talentId])
}

model MediaAsset {
  id         String   @id @default(cuid())
  talentId   String
  talent     TalentProfile @relation(fields: [talentId], references: [id])
  kind       String   // image | video | audio
  url        String
  thumbUrl   String?
  durationMs Int?
  isPrimary  Boolean  @default(false)
}

model Message {
  id         String   @id @default(cuid())
  threadId   String
  fromId     String
  from       User     @relation("from", fields: [fromId], references: [id])
  toId       String
  to         User     @relation("to", fields: [toId], references: [id])
  body       String
  flagged    Boolean  @default(false)  // anti-leakage detection
  createdAt  DateTime @default(now())
}

model Verification {
  id          String   @id @default(cuid())
  userId      String
  user        User     @relation(fields: [userId], references: [id])
  kind        String   // national_id, commercial_registry, tax_id
  documentUrl String
  status      VerificationStatus @default(PENDING)
  reviewedAt  DateTime?
  expiresAt   DateTime?
}

model Shortlist {
  id         String   @id @default(cuid())
  producerId String
  roleId     String
  talentId   String
  note       String?
  createdAt  DateTime @default(now())
  @@unique([producerId, roleId, talentId])
}

model BookingConfirmation {
  id         String   @id @default(cuid())
  roleId     String
  talentId   String
  producerId String
  status     String   // issued | accepted | declined | completed
  note       String?
  createdAt  DateTime @default(now())
}
```

---

## 3b. Matching Algorithm & Visibility Rules

### Matching Pipeline (MVP — rule-based, two stages)

**Stage 1 — Hard filters (binary include/exclude).** Talent is excluded if ANY fail:
- Gender matches role requirement (if specified)
- Age within `role.ageMin..ageMax`
- City/governorate matches role location, OR `talent.openToTravel == true`
- Dialect overlap: `role.dialects ∩ talent.dialects ≠ ∅` (if role specifies)
- Category matches: `role.category ∈ talent.categories`
- `talent.completeness ≥ 60`
- `talent.visibility == PUBLIC` (APPLICATIONS_ONLY/HIDDEN talents excluded from open search; see visibility table below)
- Producer not in `talent.blockedProducers`
- If `talent.isMinor == true`, `guardianConsentStatus == APPROVED`

**Stage 2 — Soft score (0–100, weighted).** Survivors ranked by:

```
score = 0.25·Verification      // 1.0 if verified badge, else 0
      + 0.20·Completeness       // talent.completeness / 100
      + 0.20·SkillsMatch         // jaccard(role.requiredSkills, talent.skills)
      + 0.15·Activity            // 1.0 if <7d, 0.6 <14d, 0.3 <30d, 0 else
      + 0.10·Ratings             // avgRating/5, only once talent has ≥3 ratings
      + 0.10·Distance            // 1 - min(distanceKm/200, 1)
```

Weights are config-driven (`packages/shared/matching/weights.ts`) so we can A/B during beta. For the **talent-facing feed**, the same function runs inverted: rank roles against the talent's profile.

### Visibility Matrix — What Producers See

| Surface | Talent visibility setting | Producer sees talent? | Contact details |
|---------|---------------------------|----------------------|-----------------|
| Talent Search (open) | PUBLIC | Yes, with masking | Masked |
| Talent Search (open) | APPLICATIONS_ONLY | No | — |
| Talent Search (open) | HIDDEN | No | — |
| Role Applications (producer's own role) | PUBLIC or APPLICATIONS_ONLY | Yes (because talent opted in by applying) | Masked |
| Role Applications | HIDDEN | No (can't apply while hidden) | — |
| After booking confirmed + accepted | Any | Yes | Unmasked (phone + email revealed both sides) |
| Blocked producer on any surface | Any | No | — |

### Fields Returned by `GET /talent/:id` (public projection)

**Always shown:**
- `id`, `displayName`, `primaryPhotoUrl`, `reelUrl`, `bio`
- `categories`, `skills`, `languages`, `dialects`, `heightCm`
- `governorate` (always); `city` only when `locationPrecision == CITY`
- `age` (derived from `dob`); when `hideAge == true`, show bucket only (e.g., "18–24", "25–34")
- `verifiedBadge`, `completenessPct`, `avgRating` (if ≥3)
- `lastActiveAt` bucketed ("Active today", "This week", "This month")

**NEVER returned in any public response:**
- `dob` (raw), national ID, phone, email, last name, exact address, guardian contact

### Search Query Rules

- Search endpoint is available to `PRODUCER` role only (RBAC guard)
- Minimum producer gate: producer must have `producer.firstProjectApprovedAt != null` OR have an admin-granted `canSearchTalent` flag — prevents scraper accounts
- Rate limit: 120 searches/hour/producer
- Results page size: 20; max depth 10 pages (prevents full-pool scraping)
- Audit log: every search query persisted (`producerId`, `filters`, `resultCount`, `ts`) for abuse investigation

### Talent-Side Privacy Controls (surfaced in Settings)

- **Profile visibility:** Public / Applications only / Hidden
- **Hide exact age** — show range bucket instead
- **Hide exact city** — show governorate only
- **Blocked producers** list
- **Last active visibility** — on/off

### Minor Safeguards (age < 18)

- Auto-set `isMinor = true` at profile creation when DOB makes them < 18
- Profile stays in `visibility = HIDDEN` until guardian consent doc uploaded AND admin-approved
- Minor profiles never appear in open search even when visibility is PUBLIC — only via explicit application
- Guardian contact is admin-visible only, never exposed to producers

---

## 4. Phased Roadmap (≈ 13–15 weeks to closed beta)

### Phase 0 — Foundation (2 weeks)
**Goal:** Walking skeleton, both apps boot, CI green, design tokens wired.

- [ ] Monorepo layout: `apps/api` (NestJS), `apps/mobile` (Expo), `packages/shared` (types, zod schemas, i18n keys)
- [ ] NestJS bootstrap: Config module, Prisma module, HealthController, Pino logging, Sentry
- [ ] Postgres + Prisma: initial migration with schema above; seed script for Egypt governorates/cities
- [ ] Expo project: Expo Router, i18next AR/EN, RTL layout detection, Cairo + Inter fonts
- [ ] Liquid Glass tokens package (see §6) imported into both apps
- [ ] CI: pnpm, lint, typecheck, unit tests, Prisma migrate check
- [ ] Sentry + Expo Updates configured
- [ ] Dev DB via Docker Compose; `.env.example` committed

### Phase 1 — Identity & Profiles (3 weeks)
**Goal:** A talent can create a complete profile; a producer can register their company.

- [ ] Phone OTP signup (Twilio/Unifonic) + email optional fallback
- [ ] JWT (access/refresh) + RBAC guards (`@Roles(UserRole.TALENT)` etc.)
- [ ] Onboarding flow: language pick → role pick (Talent / Producer) → role-specific wizard
- [ ] Talent profile create/edit: display name, DOB, gender, city/governorate, height, categories (multi), languages, dialects, skills
- [ ] Media upload: signed R2 URLs, image compression on device, video ≤ 60s, max 10 assets, 1 primary photo required
- [ ] Profile completeness score (server-computed), progress ring on mobile
- [ ] Producer profile create/edit: company name, type, city, website
- [ ] Account settings: language toggle, logout, delete account (PDPL compliance)
- [ ] **Privacy controls screen (talent):** visibility (Public/Applications-only/Hidden), hide age, hide exact city, blocked producers list, last-active visibility
- [ ] **Minor detection:** auto-flag if DOB < 18 → force `HIDDEN` until guardian consent uploaded + admin-approved
- [ ] `GET /me`, `PATCH /me`, `GET /talent/:id` (public projection), `GET /producer/:id`

**Acceptance:**
- Completeness ≥ 60 unlocks applications
- All forms mirror in RTL; validation messages in AR + EN
- Primary photo always shown; others lazy-loaded

### Phase 2 — Projects & Roles (3 weeks)
**Goal:** A producer can post a multi-role project; admins gate first-time posts.

- [ ] Project Wizard (7 steps, matches `product-overview.md`): type → roles (add N) → specs → logistics → compensation (display-only) → media → review
- [ ] Nested role editor with add/duplicate/remove
- [ ] Draft autosave (local + server)
- [ ] Submit → `PENDING_REVIEW`; admin dashboard (simple web view in Expo Web or a thin Nest admin view) to approve/reject
- [ ] Project detail view (talent-facing): roles list, producer card (masked contact), apply CTA
- [ ] Post-publish edit rules: change to dates/description allowed; role structure frozen after first application
- [ ] Close/reopen project; close role
- [ ] `POST /projects`, `POST /projects/:id/submit`, `POST /admin/projects/:id/approve`

**Acceptance:**
- First-time producer gets "pending review" state with clear SLA copy
- Subsequent posts from approved producers publish immediately
- Role card shows Paid/Unpaid badge prominently

### Phase 3 — Discovery & Applications (3 weeks)
**Goal:** Talent finds and applies to roles; producers search and shortlist.

- [ ] **Talent Feed:** paginated published roles, sorted by recency + match score (see §3b)
- [ ] Rule-based matching engine (§3b): hard filters + weighted soft score; weights in `packages/shared/matching/weights.ts`
- [ ] **Filters:** category, governorate/city, dialect, pay status, age range
- [ ] **Talent Search (producer-side):** same filter set + text search; results return `TalentCard` (public projection only — no contact info)
- [ ] **Search RBAC gate:** only producers whose first project was approved (or admin-flagged) can search
- [ ] **Search rate limit:** 120/hr/producer; pagination capped at 10 pages × 20 results
- [ ] **Search audit log:** persist `producerId`, filters, resultCount per query
- [ ] **Visibility enforcement:** exclude `APPLICATIONS_ONLY` / `HIDDEN` / minor profiles from open search; exclude producers in `blockedProducers`
- [ ] Talent card: primary photo, name, city, age, categories (max 3), verified badge, rating placeholder
- [ ] **Apply flow:** pick media → optional note → submit; one application per (role, talent)
- [ ] **Shortlist:** producer favorites a talent against a role; shortlist view with compare (up to 4)
- [ ] Application manager (producer): grid + filter (new/shortlisted/rejected), change status
- [ ] My Applications (talent): status timeline
- [ ] `GET /roles`, `GET /roles/:id`, `POST /roles/:id/apply`, `GET /me/applications`, `POST /shortlists`, `PATCH /applications/:id`

**Acceptance:**
- Search returns in < 500ms on 10k seeded profiles
- Talent with completeness < 60 gets blocked at apply with guidance
- Shortlist compare view works in RTL

### Phase 4 — Messaging & Booking Coordination (2 weeks)
**Goal:** Producers and talent communicate safely on-platform; bookings get confirmed for coordination only.

- [ ] WebSocket thread (NestJS Gateway + Redis adapter) or polling MVP (simpler; socket later)
- [ ] Thread created only after producer initiates (talent cannot cold-DM)
- [ ] Anti-leakage scanner: regex for phone/email patterns → flag message + show nudge banner; don't block
- [ ] Booking Confirmation screen: "This is a coordination record, not a contract. Payment is arranged externally." (AR + EN)
- [ ] Producer issues confirmation → talent accepts/declines
- [ ] Status progresses: `issued → accepted → completed`
- [ ] Ratings v0 (one-way, producer → talent): 1–5 + short text, shown on profile after 3 ratings
- [ ] Notifications (in-app inbox): new message, shortlisted, booking issued, rating received

**Acceptance:**
- Leakage flag triggers on +20 / 01XXX / `@gmail.com` patterns
- Booking disclaimer visible in AR and EN on every confirmation
- No payment UI anywhere in the app

### Phase 5 — Polish & Closed Beta (2 weeks)
**Goal:** Trust signals, notifications, beta release to invited users.

- [ ] Verified Producer badge: admin-granted after manual document review
- [ ] Talent ID verification (manual review, no OCR vendor yet) → Verified badge, 12mo expiry
- [ ] Push notifications via Expo Push: new matching role (talent), new application (producer), new message
- [ ] Deep links: `role/:id`, `talent/:id`, `booking/:id`
- [ ] Onboarding polish pass against Liquid Glass
- [ ] Report user / report listing + admin queue
- [ ] Privacy policy + ToS (PDPL-compliant, AR + EN)
- [ ] Closed beta invite flow (invite-only code)
- [ ] Analytics: PostHog events for funnel (signup → profile complete → first application → first shortlist → first booking)

**Acceptance:**
- ≥ 50 seed talents, ≥ 10 seed producers, ≥ 5 live projects before beta opens
- Crash-free sessions > 99% on both iOS + Android (Sentry)

---

## 5. Explicitly Out of Scope (Pre-launch MVP)

- Any payment processing (Vodafone Cash, Fawry, InstaPay, Stripe) — **all financial transactions external**
- Commission, subscriptions, featured placements
- AI / ML matching (Phase 2 of matching remains post-MVP)
- Self-tape "sides" delivery system (removed again after it was built; docs/round-4/SIMPLIFICATION.md)
- In-app audition calendar + scheduling
- Agent / roster tools
- Automated OCR + liveness (manual review only for MVP)
- E-signatures / contract generation
- Web app (mobile-first; web admin is minimal)
- Video calls / live auditions
- Multi-agency collaboration workspaces
- Escrow / dispute resolution

---

## 6. Liquid Glass Design System (RN/Expo)

**Philosophy:** minimalist, modern, restrained. Content leads; glass is a supporting layer, never the subject. Inspired by Apple's Liquid Glass (iOS 26), Linear, and Arc — disciplined neutrality with a single signature accent.

**Core principles:**
1. **Neutral-first palette.** No decorative gradients in the base. A near-white light mode and near-black dark mode with cool-neutral tint.
2. **One accent, used sparingly.** A single deep ink-blue for primary CTAs, selection states, and focus rings — nothing else.
3. **Glass as affordance, not decoration.** Only floating/elevated surfaces get glass: tab bar, sheets, modal headers, sticky filter chips. Inline cards are flat with a 1px hairline border.
4. **Typography does the heavy lifting.** Generous sizing, tight tracking, high hierarchy contrast. Cairo (AR) + Inter Tight (EN).
5. **Whitespace over dividers.** Spacing communicates grouping; lines are a last resort.
6. **Monochromatic depth.** Shadows are low-opacity, cool-neutral — no warm brown undertones.

### Tokens — Color

```ts
// packages/shared/design/tokens.ts
export const color = {
  // Canvas — flat, no gradients
  bg: {
    light: '#FAFAF7',    // warm off-white, paper-like
    dark:  '#0A0A0B',    // near-black, cool
  },
  // Elevated content background (flat cards)
  surface: {
    light: '#FFFFFF',
    dark:  '#141416',
  },
  // Glass — translucent, used ONLY on floating layers
  glass: {
    light: 'rgba(255,255,255,0.72)',
    dark:  'rgba(22,22,26,0.64)',
  },
  glassBorder: {
    light: 'rgba(10,10,12,0.06)',
    dark:  'rgba(255,255,255,0.08)',
  },
  // Text
  text: {
    primary:   { light: '#0A0A0B', dark: '#FAFAF7' },
    secondary: { light: '#5A5C63', dark: '#9AA0A8' },
    tertiary:  { light: '#8B8E96', dark: '#6B6E76' },
  },
  // Hairlines
  border: {
    light: 'rgba(10,10,12,0.08)',
    dark:  'rgba(255,255,255,0.10)',
  },
  // Single signature accent — ink blue, used sparingly
  accent:     '#1D4ED8',         // primary CTAs, selection
  accentSoft: 'rgba(29,78,216,0.08)',
  // Semantic (muted — no neon)
  success: '#0F766E',            // teal, not green
  warning: '#B45309',            // amber, desaturated
  danger:  '#B91C1C',            // brick, not hot red
  // Shadows — cool-neutral, low-opacity
  shadow: {
    sm: 'rgba(15,17,22,0.04)',
    md: 'rgba(15,17,22,0.08)',
    lg: 'rgba(15,17,22,0.12)',
  },
};
```

### Tokens — Type, Space, Radius, Motion

```ts
export const typography = {
  ar: { family: 'Cairo', weights: { regular: '400', medium: '500', semibold: '600', bold: '700' } },
  en: { family: 'InterTight', weights: { regular: '400', medium: '500', semibold: '600', bold: '700' } },
  scale: {
    display: { size: 40, lineHeight: 44, letterSpacing: -1.0, weight: '600' },
    h1:      { size: 28, lineHeight: 34, letterSpacing: -0.6, weight: '600' },
    h2:      { size: 22, lineHeight: 28, letterSpacing: -0.4, weight: '600' },
    h3:      { size: 18, lineHeight: 24, letterSpacing: -0.2, weight: '600' },
    body:    { size: 16, lineHeight: 24, letterSpacing:  0.0, weight: '400' },
    bodySm:  { size: 14, lineHeight: 20, letterSpacing:  0.0, weight: '400' },
    label:   { size: 13, lineHeight: 18, letterSpacing:  0.2, weight: '500' },
    caption: { size: 12, lineHeight: 16, letterSpacing:  0.2, weight: '500' },
  },
};

// 4pt base grid — generous spacing
export const space = { '0': 0, '1': 4, '2': 8, '3': 12, '4': 16, '5': 20, '6': 24, '8': 32, '10': 40, '12': 48, '16': 64 };

// Restrained radii — soft but not pillowy
export const radius = { xs: 6, sm: 10, md: 14, lg: 18, xl: 24, pill: 999 };

// Blur intensity — lower is more restrained
export const blur = { sm: 14, md: 22, lg: 32 };

export const motion = {
  // Minimal, purposeful motion
  duration: { fast: 120, base: 200, slow: 320 },
  easing:   { standard: 'cubic-bezier(0.2, 0, 0, 1)', emphasized: 'cubic-bezier(0.3, 0, 0, 1)' },
};

export const elevation = {
  // No elevation for inline content — use hairlines instead
  card:  { offsetY: 0,  blur: 0,  color: 'transparent' },
  // Floating glass layers only
  float: { offsetY: 2,  blur: 12, color: color.shadow.sm },
  sheet: { offsetY: 8,  blur: 32, color: color.shadow.md },
  modal: { offsetY: 16, blur: 48, color: color.shadow.lg },
};
```

### Primitives (`packages/ui`)

**Flat (majority of screens):**
- `<Surface />` — flat card, `surface` bg, 1px hairline border, radius `md`, no shadow
- `<Divider />` — 1px `border` line, used rarely
- `<Stack />` / `<HStack />` — spacing primitives with logical (RTL-aware) gap
- `<Text variant="display|h1|h2|h3|body|bodySm|label|caption" tone="primary|secondary|tertiary" />`
- `<Button variant="primary|secondary|ghost|destructive" size="sm|md|lg" />` — solid accent / hairline outline / text only
- `<Input />` — flat, hairline border, accent focus ring (2px), no inner shadow
- `<Chip selected />` — pill, soft `accentSoft` fill when selected
- `<Avatar />` — circular, no border in light mode, 1px hairline in dark
- `<Badge tone="neutral|accent|success|warning|danger" />` — small, uppercase label caption

**Glass (floating layers only — used sparingly):**
- `<GlassBar />` — floating bottom tab bar; `expo-blur` + glass bg + hairline top border
- `<GlassSheet />` — bottom sheet / modal; blur `lg`, radius `xl` top corners
- `<GlassStickyHeader />` — appears when content scrolls under; blur `md`
- `<GlassToast />` — transient notification

### Glass Recipe (single source of truth)

```tsx
// Every glass surface composes these three layers, in order:
<BlurView intensity={blur.md} tint={scheme}>
  <View style={{
    backgroundColor: color.glass[scheme],
    borderTopWidth:  StyleSheet.hairlineWidth,
    borderTopColor:  color.glassBorder[scheme],
    // no inner highlight, no refraction — keep it clean
  }}>
    {children}
  </View>
</BlurView>
```

No rainbow tints, no refractive edges, no gradient overlays. The hairline top border is the only decoration.

### When to Use Glass vs Flat

| Surface | Treatment | Why |
|---------|-----------|-----|
| Talent card in feed | **Flat Surface** | Content-first; glass on every card = visual noise |
| Role card in feed | **Flat Surface** | Same |
| Bottom tab bar | **Glass** | Floats over scrolling content |
| Filter sheet | **Glass** | Transient overlay |
| Apply / Booking sheet | **Glass** | Modal layer |
| Sticky search header | **Glass** when content underlaps | Signals overlay |
| Inline inputs, chips, buttons | **Flat** | Primary actions, not containers |
| Profile hero section | **Flat** with large imagery | Let the photo be the hero |

### Typography Rules

- Display (40pt) only for onboarding hero and empty states
- H1 (28pt) for screen titles
- Body (16pt) is the workhorse; never fall below 14pt for any readable content
- Tabular numbers for age, rating, distance
- Tracking tightens as size grows (`-1.0` on display, `0` on body)
- AR and EN share the same scale — Cairo and Inter Tight have compatible x-heights at these sizes

### Dark Mode

- Not an afterthought — designed in parallel
- `bg.dark = #0A0A0B` (cool near-black, never pure `#000`)
- Text secondary/tertiary lightened more than in light mode to keep legible contrast
- Glass tint switches to `dark`; opacity drops slightly (0.64 vs 0.72 in light) so background motion reads
- Avoid adjusting accent color between modes — `#1D4ED8` reads well on both

### Implementation Notes

- `expo-blur` on iOS (native). On Android, `BlurView` is approximate — accept the fidelity gap; low-end Androids auto-fallback to semi-opaque flat surface via `Platform.select`
- Animate with `react-native-reanimated` v3; keep motion under 320ms; never animate layout
- RTL: every primitive uses logical props (`paddingStart`/`paddingEnd`, `marginStart`, `textAlign: 'left'` becomes "start")
- Touch targets ≥ 44pt; primary CTAs ≥ 48pt
- Cards over imagery: 40% black scrim beneath the glass for text legibility; never bake scrim into the image
- Icons: outline-weight only (Lucide or Phosphor thin). No filled icon variants except selected tab states.
- Illustrations: monochromatic line art, single accent fill. No multi-color mascots.

### Screens Prioritized for Design Pass (in order)

1. **Onboarding** — display typography on `bg`, single accent CTA
2. **Feed** — flat cards, glass bottom tab bar appearing on scroll
3. **Filter sheet** — glass sheet with flat controls inside
4. **Profile (talent public view)** — hero image, flat metadata rows, no dividers
5. **Apply sheet** — glass modal, single accent primary CTA
6. **Messaging thread** — flat messages, glass header with blur-on-scroll

### Anti-Patterns (what this system refuses)

- ❌ Multiple accent colors
- ❌ Gradient buttons
- ❌ Neon success/warning/danger
- ❌ Glass on every card
- ❌ Drop shadows under inline content
- ❌ Warm browns or sunset gradients anywhere
- ❌ Filled icons outside of selected states
- ❌ Dividers between every row
- ❌ Decorative blobs, shapes, or backgrounds

---

## 7. API Surface (MVP endpoints)

```
POST   /auth/otp/request           { phone }
POST   /auth/otp/verify            { phone, code } -> { access, refresh }
POST   /auth/refresh

GET    /me
PATCH  /me
DELETE /me                          // PDPL

POST   /talent/profile              (TALENT)
PATCH  /talent/profile
PATCH  /talent/privacy              (TALENT)   // visibility, hideAge, locationPrecision
POST   /talent/block                (TALENT)   // block a producer
DELETE /talent/block/:producerId
GET    /talent/:id                             // public projection, respects visibility
GET    /talent/search               (PRODUCER, rate-limited, RBAC-gated)

POST   /producer/profile            (PRODUCER)
PATCH  /producer/profile
GET    /producer/:id

POST   /media/upload-url            // signed R2
POST   /media                       // register asset

POST   /projects                    (PRODUCER)
PATCH  /projects/:id
POST   /projects/:id/submit
POST   /projects/:id/close
GET    /projects/:id
GET    /roles                       // public feed, with filters
GET    /roles/:id

POST   /roles/:id/apply             (TALENT, completeness >= 60)
GET    /me/applications             (TALENT)
GET    /projects/:id/applications   (PRODUCER, owner)
PATCH  /applications/:id            // status change

POST   /shortlists                  (PRODUCER)
DELETE /shortlists/:id

POST   /threads                     (PRODUCER initiates only)
GET    /threads
GET    /threads/:id/messages
POST   /threads/:id/messages

POST   /bookings                    (PRODUCER)
PATCH  /bookings/:id                // accept/decline/complete
POST   /ratings                     (PRODUCER -> TALENT, booking required)

POST   /verifications               // upload doc
GET    /me/verifications

POST   /reports                     // user or listing

# Admin
GET    /admin/projects?status=pending
POST   /admin/projects/:id/approve
POST   /admin/projects/:id/reject
POST   /admin/verifications/:id/approve
```

---

## 8. Non-Functional Requirements

- **Localization:** every user-facing string via i18n key; AR default; `I18nManager.forceRTL(true)` when locale=ar
- **Performance:** feed first paint < 1.5s on 3G; image lazy-load; TanStack Query caching
- **Offline:** read-only cache for my profile + my applications; draft project autosave to AsyncStorage
- **Security:** JWT rotation, refresh token in secure storage, rate limit OTP (5/hr/phone), server-side file type + size validation, signed media URLs with 1h TTL
- **Privacy (PDPL):** explicit consent on signup, data export endpoint, delete-account cascades soft-delete then hard-delete after 30 days
- **Testing:** 80% coverage on services; e2e on apply flow + post-project flow via Detox
- **Observability:** Sentry (mobile + api), Pino structured logs, PostHog product analytics

---

## 9. Success Metrics for Beta

| Metric | Target |
|--------|--------|
| Signup → profile-complete conversion | ≥ 55% |
| Avg roles per talent application session | ≥ 2 |
| Producer time-to-first-shortlist | < 48h |
| Crash-free sessions | > 99% |
| Leakage detection hit rate (manual audit) | > 80% of known offenders flagged |

---

## 10. Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| Low talent liquidity at launch | Seed with 50+ invited talents; film-school partnerships |
| Producers bypass platform to WhatsApp | Anti-leakage scanner + booking-confirmation incentive; contact masking |
| Android blur fidelity on low-end devices | `Platform.select` fallback to semi-opaque surface without blur |
| Arabic RTL regressions | Snapshot tests with `forceRTL(true)`; visual regression via Detox screenshots |
| Manual verification bottleneck | Simple admin queue + SLA banner; automate OCR post-MVP |
| PDPL non-compliance | Legal review of ToS/Privacy before beta; data export + delete endpoints built in Phase 5 |

---

## 11. Cut List (if we need to ship faster)

In priority order of what to cut:
1. Ratings v0 → push to post-beta
2. WebSocket messaging → polling every 10s works for beta
3. Booking confirmation → keep, but strip accept/decline (issue + complete only)
4. Push notifications → email/SMS fallback for beta
5. Shortlist compare view → single-talent shortlist toggle is enough

---

## 12. Immediate Next Steps

1. Approve this plan
2. Spin up monorepo + Phase 0 checklist as GitHub issues
3. Build Liquid Glass primitives in `packages/ui` before touching feature screens
4. Seed Egypt taxonomy: governorates, cities, dialects, skill vocabulary
5. Kick off Phase 1 with Talent onboarding as the first user-facing slice
