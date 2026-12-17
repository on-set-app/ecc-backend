# Egyptian Casting Platform — Product Documentation Plan (Doc 2)

## Market Opportunity
- USD 2.37B Egyptian advertising market, growing film industry
- Competitor: Mixfame (UAE-focused, 215K+ talents) — validates model, lacks Egypt-first features

---

## Target Audience

| User Type | Description | Pain Points |
|-----------|-------------|-------------|
| Actors/Models | Aspiring & professional talent | Lack of visibility, no centralized platform |
| Voice Artists | VO for ads, dubbing, content | Difficulty showcasing audio portfolios |
| Extras/Dancers | Background performers | No organized booking system |
| Producers | Film, TV, ad production companies | Time-consuming casting, unreliable talent pools |
| Casting Directors | Agency professionals | Manual search, scattered talent data |
| Independent Filmmakers | Low-budget creators | Limited access to affordable talent |
| Content Creators | Social media, digital content | Need quick, flexible talent matching |

---

## Revenue Strategy

| Phase | Model | Details |
|-------|-------|---------|
| Launch (6 months) | 100% Free | Build user base, gather data |
| Growth | Freemium | Free tier + Premium subscriptions |
| Maturity | Freemium + Commission | 5–10% on successful bookings |

**Revenue Streams:**
1. Producer Subscriptions (monthly/annual)
2. Talent Premium (boost, visibility, analytics)
3. Featured Listings (promoted profiles)
4. Commission on bookings (later phase)
5. Verification Badges (paid or included in premium)

**Egypt-specific:** EGP pricing, Vodafone Cash / Fawry / InstaPay, flexible payment plans

---

## User Journeys

**Talent:** Download → Profile creation (photos, videos, attributes, skills) → Verification → Browse/notifications → Apply → Shortlisted → Receive booking confirmation → Complete work → Rated → Reputation grows
*(Payment is arranged directly with the producer outside the platform)*

**Producer:** Download → Business verification → Create project (wizard) → Define requirements → Browse talent / AI suggestions → Shortlist → Contact → Issue booking confirmation → Rate talent → Repeat
*(Payment to talent is handled externally — platform is not a payment processor)*

---

## Project Wizard (7 Steps)
1. Project Type — Film / TV / Commercial / Social Media / Event
2. Role Details — Character description, requirements
3. Talent Specs — Age, gender, look, skills, languages
4. Logistics — Location, dates, duration, relocation
5. Compensation — Range or fixed (for reference only; payment handled externally)
6. Media — Reference images, mood boards, scripts
7. Review & Post

---

## Matching Algorithm

**Phase 1 (Rule-Based — Free):**
- Filters: gender, age, location, height, skin tone, hair, eyes, languages, skills, experience, availability
- Sort: profile completeness, recent activity, distance

**Phase 2 (AI-Enhanced — Premium):**
- Portfolio quality scoring (image/video analysis)
- Historical success rate + response time metrics
- Semantic matching (role description ↔ talent profile)
- Availability prediction
- Similar successful casting patterns

---

## Rating System

**Initial Phase:** Profile Completeness (0–100), Verification Status, Attribute Match Score, Activity Score

**Mature Phase:**
- Producer → Talent: Professionalism, punctuality, performance
- Talent → Producer: Clarity of brief, professionalism, communication
- Booking success rate, repeat booking rate, response time

---

## Trust & Lock-in

**Producers:** Verified talent pool, AI matching, booking confirmations, dispute resolution support, talent history, project management tools

**Talent:** Verified producers (no scams), portfolio analytics, opportunity notifications, rating builds credibility

**Anti-Leakage:** Contact info hidden until booking confirmed on-platform, in-app messaging monitors for off-platform contact attempts, penalties for off-platform deal-making
**Note:** The platform does not process or hold payments. All financial transactions between producers/agencies and talent occur externally and are the parties' own responsibility.

---

## Legal & Verification (Egypt)

**Talent:** National ID, age verification (parental consent for minors), portfolio check, optional Syndicate membership

**Producers:** the company rep's ID (company) or the national ID (individual) is the only required document; Commercial Registry, Tax ID, business license, agency credentials and the passport are optional (owner, 2026-12-17)

**Agencies/CDs:** Business license, agency registration, rep ID, professional credentials

**Process:**
1. Document upload (encrypted)
2. Automated OCR validation
3. Manual review
4. Verified badge (valid 1 year)
5. Annual re-verification

**Data Protection:** Egyptian Data Protection Law, GDPR-inspired consent, documents deleted post-verification

**Legal:** ToS (AR/EN), dispute resolution support, booking confirmation templates, age-appropriate content policies, anti-harassment

---

## Competitive Analysis

| Feature | Our Platform | Mixfame |
|---------|-------------|---------|
| Focus | Egypt-first | UAE/MENA |
| Language | Arabic + English | English only |
| Pricing | EGP-friendly | USD-based |
| Verification | ID + Portfolio | Basic |
| Matching | AI-enhanced | Manual search |
| Payments | External (not platform-managed) | External |

---

## Tech Stack
- Mobile: React Native (iOS + Android)
- Backend: Node.js / Python (FastAPI)
- Database: PostgreSQL + Redis
- Storage: AWS S3 / Cloudflare R2
- AI/ML: Python (scikit-learn → TensorFlow later)

---

## Deliverables
1. PRD — Full feature specifications
2. User Personas
3. User Journey Maps
4. Wireframes — Key screens (designed in Stitch)
5. Technical Architecture
6. Go-to-Market Plan
7. Financial Projections

---

## Marketing

**Pre-Launch:** Teaser content (Instagram/TikTok/Facebook), micro-influencer actors, film school partnerships

**Launch:** "First 1000 talents get lifetime premium", referral program, #MyCastingStory UGC challenge, film school partnerships

**Growth:** Success stories, producer testimonials, virtual open calls, Egyptian film festival collabs

**Content Pillars:** Acting tips, behind-the-scenes, talent spotlights, producer interviews, platform tutorials
