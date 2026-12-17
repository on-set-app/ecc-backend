# Egyptian Casting Platform — Product Documentation (Doc 1)

## Executive Summary
Mobile-first casting marketplace for Egypt. Connects talent (actors, models, voice artists, extras, dancers) with producers, casting directors, agencies, and content creators.

- **Mission:** Fast, trustworthy, data-driven casting in Egypt
- **Differentiators:** Egypt-first, Arabic-first, rigorous verification, mobile-native UX, smart matching, interactive project wizard
- **Launch:** 6 months free → freemium + commission

---

## Market Context
- Egypt's media/ad economy expanding; casting fragmented across WhatsApp/Facebook
- Pain points: low trust, no verification, time-consuming search, payment risk
- Competitor: Mixfame (UAE-centric) — validates model but lacks Egypt-first features

---

## Users & Personas

| Role | Need |
|------|------|
| Talent | Visibility, legitimate jobs, safe payment, portfolio growth |
| Producer | Fast/reliable shortlists, compliance, protection |
| Agency/CD | Pipeline tools, collaboration, verification |

Jobs-to-be-done:
- Producer: "Post a role → strong shortlist within 24h"
- Talent: "Apply in two taps → track progress end-to-end"
- Agency: "Manage multiple roles, collaborate, maintain pipeline"

---

## Business Model

**First 6 months:** 100% free

**After 6 months:**
- Commission: 5–8% on bookings (A/B test)
- Producer Basic: ~EGP 299/mo
- Producer Pro: ~EGP 899/mo
- Talent Premium: ~EGP 99/mo
- Featured placements + Verification badges

---

## Anti-Leakage Strategy
- Mask contact details until booking is confirmed on-platform
- In-app messaging detects phone/email patterns → nudge to confirm booking on-platform
- Watermarked media previews; gated downloads after booking confirmed
- Producer-only benefits tied to in-platform usage
- **Note:** Payments between producers/agencies and talent are handled entirely outside the platform. The platform provides booking confirmation for coordination only — no financial transactions are processed by the platform.

---

## User Journeys

### Talent
1. Signup → choose Talent → AR/EN → guided profile creation
2. Optional ID verification → badge
3. Discover via feed/filters → apply with pre-filled profile + note
4. Message, callbacks, submit auditions
5. Receive booking confirmation → perform → rating → reputation grows
   *(Payment is arranged directly between talent and producer outside the platform)*

### Producer
1. Signup → choose Producer/Agency → business verification
2. Post project via Wizard; define roles
3. Browse/search or receive suggested shortlists
4. Shortlist → message → audition requests → select
5. Issue booking confirmation → rate talent
   *(Payment to talent is handled externally — platform is not responsible for financial transactions)*

---

## Project Wizard (7 Steps)
1. **Project Type** — Film / TV / Commercial / Social / Event
2. **Roles** — Title, number of talents, description, references
3. **Talent Specs** — Age, gender, look (skin tone, hair, eyes), height, body type, languages + accents, skills, experience, optional syndicate
4. **Logistics** — City/location, shoot dates, time windows, relocation/travel
5. **Compensation** — Paid/unpaid, budget range, buyout/usage, currency (EGP), payment schedule
6. **Media** — Reference images, scripts, mood boards, look-books
7. **Review & Publish** — Visibility, deadline, NDA, language

---

## Matching System

**Phase 1 (MVP) — Rule-Based:**
- Hard filters: Gender, age, city/proximity, languages, availability
- Soft scoring: Profile completeness, verification, skills match, ratings, responsiveness, activity, distance
- Score = w1·Verification + w2·Completeness + w3·SkillsMatch + w4·Availability + w5·Activity + w6·Ratings + w7·Distance

**Phase 2 (Premium):**
- Portfolio quality heuristics
- Semantic role-to-profile matching
- Availability prediction
- Producer intent signals

---

## Rating & Reputation
- Early phase: Completeness, Verification, Attribute Match, Activity, On-time submissions
- Mature phase: Bidirectional (Professionalism, Punctuality, Performance, Communication / Clarity, Payment reliability)
- Recency-weighted; moderation tools; anti-bias prompts

---

## Legal & Verification (Egypt)
- PDPL (Law 151/2020): consent, minimization, breach notification
- Minors: parental consent + guardian ID
- E-signatures with hash/timestamp
- Talent: National ID OCR + selfie liveness → badge (valid 12mo)
- Producer: the representative's ID (company) or the national ID (individual) → badge (valid 12mo);
  Commercial Registry, Tax ID, business license and the passport are optional (owner, 2026-12-17)
- Encrypted docs, deleted post-review per retention policy

---

## UI/UX (for Stitch)

**Design Principles:** Mobile-first, Arabic-first (full RTL), low-friction, progressive disclosure, WCAG AA

**Design System:**
- Colors: Primary/Secondary, Success, Warning, Danger, Neutral 100–900, light/dark
- Typography: Arabic/Latin pairing, H1–H6, body, caption, RTL-optimized
- Spacing: 4/8pt grid; 44px touch targets
- Components: App bar, Tabs, Cards, Chips, Filter sheets, Inputs, Date/Time pickers, Uploaders, Steppers, Empty states, Toasts, Badges, Tooltips

**Bottom Nav:** Home (Feed) | Search | Post (Producer only) | Messages | Profile

**Key Screens:**
- Onboarding (role select + language toggle)
- Talent Profile Create/Edit
- Talent Discover/Feed
- Project Wizard
- Talent Search
- Talent Card
- Shortlist & Compare
- Messaging & Auditions
- Booking Confirmation (coordination only — no payments)
- Ratings & Reviews
- Settings & Verification

---

## Tech Stack
- **Mobile:** React Native (iOS/Android), AR/EN, push notifications
- **Backend:** Node.js or Python (FastAPI), REST/GraphQL, JWT, RBAC
- **Data:** PostgreSQL, Redis, S3/R2, CDN
- **KYC:** ID OCR + liveness service
- **Security:** OWASP MAS/Top 10, encrypted PII, audit logs

---

## Roadmap
- **Month 0–1:** Design system, wireframes, data model, MVP scope
- **Month 2–3:** MVP build → closed beta
- **Month 4–5:** Booking confirmation flow, anti-leakage v1, soft launch
- **Month 6:** Public launch (6-month free window)
- **Month 7–9:** Premium tiers, AI suggestions v1, agency tooling
- **Month 10–12:** Scale trust & safety, pricing optimization
