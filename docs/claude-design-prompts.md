# Claude Design Prompts — Egyptian Casting Platform (UI/UX Only)

> Prompts written for **Claude Design** (Anthropic Labs, launched 2026-04-17). These generate visual UI/UX mockups — screens, flows, and prototypes — not code. Each prompt is a design brief: describe the look, feel, layout, and interactions; let Claude Design render the visual and use inline comments / sliders to refine.

---

## How To Use Claude Design With These Prompts

1. **Set up a project** in Claude Design for "Casting Egypt — Mobile App".
2. **Upload brand assets first** (once, at project start):
   - `egyptian-casting-platform/stitch/tokens.json` (color, typography, spacing, radius)
   - `egyptian-casting-platform/stitch/strings_ar.json` + `strings_en.json`
   - Any reference moodboard images (editorial fashion, Egyptian cinema stills, premium marketplace apps)
3. **Paste Prompt 0** as the project-wide brief so Claude Design applies it consistently to every screen.
4. **Generate one screen per prompt** (Prompts 1–20). After each render:
   - Leave inline comments on specific elements ("make this CTA taller", "tighten spacing here").
   - Use Claude Design's auto-generated sliders to tune padding, scale, saturation, radius.
   - Ask for state variants ("show the empty state", "show the loading state") as follow-ups.
5. **Export** when happy: PDF for review, PPTX for pitch decks, or push to Canva for stakeholder handoff.

---

## Prompt 0 — Project Brief (set once as project context)

```
This project is the mobile UI/UX for "Casting Egypt" — an Arabic-first casting marketplace for Egyptian actors, models, voice artists, and producers.

Apply to EVERY screen in this project:

FORMAT
- Mobile only, 375×812 canvas, rounded iPhone frame visible around each screen.
- Arabic is the DEFAULT language and layout is RTL. Cairo typeface for Arabic, Inter for any Latin fallback.
- Every screen should have an AR version as primary and an EN mirror as secondary.

BRAND DIRECTION
- Editorial, premium, confident. Think Behance × LinkedIn × Airbnb — NOT a dating app, NOT a gig-worker app, NOT a cutesy template.
- Generous whitespace, strong type hierarchy, restrained use of color.
- Primary color is royal blue #246BFD used sparingly for CTAs and accents.
- Neutrals: surface #FFFFFF, ink #0B0F14, mid-gray #6B7785, hairline #EEF2F6.
- Support a dark variant: surface #0F141A, ink #F4F7FA.

IMAGERY
- Placeholder portraits should look like real casting headshots — diverse Egyptian talent, natural lighting, neutral backdrops. No stock-photo clichés.
- Moodboard / hero imagery: cinematic, warm desaturated palette, occasional film-grain texture.

UX PRINCIPLES (visible in designs)
- Bottom tab bar: Home · Search · Post (center, raised) · Messages · Profile.
- Anti-leakage: any phone, email, or social handle on a talent profile must render as a blurred/locked row with a small lock icon and microcopy "يظهر بعد تأكيد الدعوة" until booking is confirmed.
- No in-app payments. No in-app contracts. Booking = coordination only. Reflect this in copy and in a soft informational banner on the Booking Confirmation screen.
- Verification badges are blue checkmarks, always next to the name, never decorative.
- 44px minimum touch targets. Directional icons (arrows, chevrons, progress) mirrored for RTL.

DELIVERABLE PER SCREEN
- A full-bleed mobile mockup on a dark neutral background (#1A1D22) with a subtle drop shadow under the device frame.
- Label the screen name in small caps above the device.
- Show key states side-by-side when relevant (default / empty / loading / error).

Confirm this brief is loaded, then I will send screen-specific prompts one at a time.
```

---

## Prompt 1 — Design System Overview Board

```
Create a single design-system reference board (landscape, not mobile) that visually catalogs:

- Color swatches: primary, neutrals (5 tints), semantic (success, warning, danger, info), light + dark surfaces. Each swatch labeled with hex and role.
- Type scale: H1 / H2 / H3 / Body / Caption in both Cairo (Arabic sample "اكتشف مواهب مصر") and Inter (English sample "Discover Egyptian talent").
- Spacing tokens: 4, 8, 16, 24, 32 shown as stacked blocks.
- Radius tokens: 6, 8, 12, 16 shown as rounded squares.
- Elevation: 3 cards at rest / pressed / lifted states.
- Iconography sample row: 12 lucide-style icons used across the app (home, search, plus, chat, user, bookmark, bell, filter, map pin, star, lock, check-badge).
- Component shelf: primary button, secondary button, ghost button, input field, chip, tag, card, avatar with verified badge, bottom tab bar.

Treat this like a printed brand style guide — editorial, grid-aligned, with gentle section dividers.
```

---

## Prompt 2 — Onboarding (3 slides + role picker)

```
Design a 4-screen onboarding sequence shown in a row on the canvas:

Screen A — "اكتشف فرص التمثيل في مصر"
- Full-bleed cinematic hero: a silhouette under a single warm spotlight on a dark stage. Grainy, filmic.
- Headline mid-screen, short supporting line below, 3 dots pagination, skip top-left.

Screen B — "ملف احترافي في مكانه الصحيح"
- Centered illustration: a stylized phone showing a headshot, a reel thumbnail, and a skills list — rendered as a soft isometric composition, not literal screenshot.

Screen C — "تواصل مع منتجين موثوقين"
- Illustration: a large blue verified checkmark with softly-floating profile cards around it.

Screen D — Role picker
- Headline "من أنت؟"
- 2×2 card grid: موهبة (Talent), منتج (Producer), مخرج كاستينج (Casting Director), صانع محتوى (Content Creator). Each card has an editorial line-art icon, Arabic label bold, English label small under it.
- Primary CTA at the bottom "ابدأ", tiny "لدي حساب بالفعل" link below it.

Keep illustrations tonally consistent — a warm editorial palette with occasional #246BFD accents.
```

---

## Prompt 3 — Authentication (Phone + OTP)

```
Two screens side by side.

Screen A — Phone login
- Large heading top-right-aligned (RTL): "سجل الدخول".
- Subline "سندخل برقم هاتفك المصري".
- Phone input with a flag+code prefix pill (🇪🇬 +20) then 10-digit Egyptian format.
- Primary CTA "أرسل الرمز" (disabled style until valid).
- Horizontal divider with "أو" centered.
- Two circular social icon buttons side-by-side: Google, Apple.
- Terms microcopy anchored to the bottom, tiny, link-styled.

Screen B — OTP verification
- Back chevron top-right.
- Heading "أدخل رمز التحقق", subline mentions the phone number sent to.
- 6 OTP boxes auto-advancing, generous spacing.
- Resend countdown "أعد الإرسال خلال 0:47".
- Show the error state as a second variant below: boxes outlined in danger red, message "الرمز غير صحيح، حاول مرة أخرى".
```

---

## Prompt 4 — Talent Profile Creation Wizard

```
Show the wizard as 6 screens in a horizontal row, each with a top progress bar (step N of 6).

Step 1 — Basic Info
- Inputs: full name, stage name (optional tag), date of birth (date picker), gender chips, city dropdown.

Step 2 — Physical Attributes
- Height slider (cm), weight slider (kg), body-type chips, skin-tone swatches row, hair-color chips, eye-color chips.
- Use small visual swatches for skin tone and eye color — not text only.

Step 3 — Skills & Languages
- Multi-chip sections: Acting / Modeling / VO / Dance / Stunts.
- Language chips: Egyptian Arabic, Khaleeji, Shami, Maghrebi, Fus-ha, English, French, Other.

Step 4 — Experience
- Years-of-experience segmented control, notable works add/remove list rows, syndicate membership toggle with tiny explainer.

Step 5 — Portfolio Upload
- 3 primary photo slots (headshot / full-body / profile) with dotted-border upload tiles, each with small "اسحب لإعادة الترتيب" hint.
- Reel video tiles (up to 2), audio sample tiles for VO talent.

Step 6 — Review & Submit
- Preview card rendered as it would appear to producers.
- Primary CTA "أكمل التسجيل".

Entire flow must feel calm and editorial — not form-heavy. Use generous top spacing, subtle section dividers, and keep all form fields visually quiet.
```

---

## Prompt 5 — Producer / Company Profile Creation

```
Four screens in a row.

Step 1 — Account type chips: individual producer / production company / agency / indie filmmaker.
Step 2 — Company details form: AR name, EN name, commercial registry no., tax ID, representative name & role.
Step 3 — Document upload page: four dotted-border upload tiles (Commercial Registry PDF, Tax Card PDF, Rep ID front+back, optional Chamber of Commerce). Each shows a small encrypted-upload lock icon and succeeds with a thumbnail preview and a green tick.
Step 4 — Review screen: "قيد المراجعة" pill, expected 24–48h, small trust-signal list "ما الذي يحدث بعد ذلك؟".

Trust should be the loudest visual note — lock iconography, calm microcopy citing Egyptian Data Protection Law, clean white surfaces.
```

---

## Prompt 6 — Home Feed (Talent View)

```
One primary mobile mockup.

- Sticky top bar: small logotype top-right (RTL), bell with badge (3) and search icon top-left.
- Greeting line "أهلاً يارا 👋" followed by subline "لديك 5 فرص جديدة تناسبك".
- Hero carousel "فرص جديدة تناسبك": horizontal scroll of 3 role posters visible. Each card has a cinematic image, role title, producer name, a small blue "87% تطابق" match chip, and a deadline countdown.
- Section "أقرب المواعيد النهائية": vertical list of 3 compact role rows with warm-orange days-left badges.
- Section "قد يعجبك": 2-column grid of 4 role cards.
- Bottom tab bar with Home active (primary blue underline + filled icon).

Use real-sounding Egyptian placeholders: "إعلان تلفزيوني — بنك الاستثمار", "دور ثانوي — مسلسل رمضان 2026", "صوت تعليقي — وثائقي قصير".
```

---

## Prompt 7 — Home Feed (Producer View)

```
One mobile mockup.

- Sticky top: company avatar + company name top-right, bell and search top-left.
- KPI row: three soft-surface chips — "مشاريع نشطة · 4", "مرشحون جدد · 27", "مقابلات اليوم · 2".
- Full-width gradient CTA card: "انشر فرصة جديدة +" with a subtle blue-to-indigo gradient, a short reassuring subline "يصلك مرشحون مطابقون خلال ساعات".
- Section "مشاريعك النشطة": vertical list of 3 project rows — each shows project cover, name, role count, application count, days-to-deadline chip.
- Section "مرشحون موصى بهم": horizontal scroll of 6 talent avatar cards (portrait + name + age/city + 2 tag chips + tiny "92%" match pill).
- Section "نشاط حديث": 4-item timeline list with icon chips (new-application, shortlisted, booking-confirmed, rating-received).

Tone: organized, calm, trustworthy. This is the screen that convinces a producer to keep using the app daily.
```

---

## Prompt 8 — Post a Role Wizard

```
Display the full 7-step role-posting wizard as 7 mobile mockups in a row. Progress bar at top of each.

Step 1 — Project type: 6 large icon cards (Film, TV Series, Commercial, Social Media, Music Video, Event/Live). Icons are editorial line-art.
Step 2 — Role basics: inputs for role name + character description (multiline, 500 char counter) + role-type segmented control.
Step 3 — Talent specs: dual-thumb age slider (5–75), gender chips, look/ethnicity chips, required-skills chips, language chips.
Step 4 — Logistics: city picker with a mini map preview, shoot-date range, duration stepper, relocation toggle.
Step 5 — Compensation: dual-thumb EGP budget slider, "قيد التفاوض" toggle alternative, required-payment-terms note input.
Step 6 — Media & refs: mood-board image upload grid, script-excerpt PDF tile, reference-video URL input.
Step 7 — Review & publish: full-preview card of how the role will appear to talent, "انشر الآن" primary CTA, "احفظ كمسودة" secondary.

Between steps 4 and 5, overlay a small inline hint card: "عرض نطاق ميزانية واضح يرفع جودة المتقدمين 3×".
```

---

## Prompt 9 — Search & Filters (Producer discovering talent)

```
Two linked mobile screens.

Screen A — Results grid
- Top: search bar with a filter icon trailing.
- Below search: horizontal row of active-filter chips with × to remove.
- Main: 2-column grid of talent cards. Each card = square portrait, name + blue verified tick, "26 · القاهرة" caption, 2 tag chips, heart/save icon top-left of the image.
- Bottom tab bar visible.

Screen B — Filter bottom sheet (90% height overlay)
- Drag handle on top.
- Collapsible sections with subtle dividers: Basics (gender, age range), Physical (height, body type, skin tone swatches, hair & eye color), Skills, Languages, Location (city multi-select + radius slider with km labels), Availability (date range picker), Verification (verified-only toggle).
- Sticky footer bar: ghost "مسح الكل" on one side, primary "تطبيق (123 نتيجة)" on the other. Result count updates live.

Also render the empty-results state of Screen A as a third variant: soft illustration, "لا يوجد نتائج مطابقة — جرب توسيع الفلاتر", 3 suggested-filter chips below.
```

---

## Prompt 10 — Talent Profile Detail (Producer viewing)

```
Two linked mobile mockups — scrolled-top and scrolled-down states of the same profile.

Top state
- Full-bleed portrait hero (3:4 ratio), back chevron top-right, save + share top-left, blue verified check overlay bottom-right of portrait.
- Identity strip below hero: name in H1, verified tick beside, meta line "26 · أنثى · القاهرة · 170 سم", a small green online dot.
- Sticky action row (visible): primary "أرسل دعوة", secondary "رسالة", ghost "أضف للقائمة القصيرة" with a star icon.
- Tabs row: نظرة عامة · معرض الأعمال · الخبرة · التقييمات.
- Overview content starts: short bio paragraph, a 4×2 attribute grid with icons (height, weight, body type, skin tone, hair, eyes, languages, experience).

Scrolled-down state
- Portfolio tab active: masonry grid of 6 image tiles + 2 video tiles (video tiles have play-button overlays) + 1 audio-sample bar.
- Sticky action row still pinned to the bottom.

CRITICAL: near the bottom of the overview include a "Contact" card whose rows (phone, email, Instagram) are rendered as blurred silver bars with a small lock icon and microcopy "يظهر بعد قبول الدعوة". Do NOT render actual contact values anywhere.
```

---

## Prompt 11 — Role Detail (Talent viewing)

```
One mobile mockup, long scrolled-top state.

- Hero: mood-board image carousel (swipe dots at the bottom).
- Title block: role name H1, project name subline, producer name + blue verified tick, a circular progress ring on the right showing "87%" with caption "تطابق".
- Quick-facts pill row (icon + short label): 📍 القاهرة, 📅 12–18 مايو, 💰 8,000–15,000 ج.م, 🕐 6 أيام.
- Section "وصف الدور": 3 short paragraphs with a "قراءة المزيد" inline link.
- Section "المتطلبات": bullet list where matching requirements are green-checked and unmet ones are neutral-dot — visually distinct so the talent sees their fit at a glance.
- Section "المنتج": mini producer card with logo, past projects count, star rating, verification tick.
- Section "تقدم بخطوات بسيطة": 3-step editorial row (apply → review → book).
- Sticky bottom action bar: primary full-width "تقدم الآن"; heart/save trailing it.

Also render the expired-deadline variant: bottom bar replaced by a disabled "انتهى الموعد" pill and a secondary "ابحث عن فرص مشابهة" link.
```

---

## Prompt 12 — Apply to Role Flow

```
Show as a 3-step bottom-sheet sequence, each sheet taking ~90% of the mobile canvas over a dimmed role-detail screen underneath.

Sheet 1 — Confirm match
- Heading "تأكد من توافقك للدور".
- List of 5 key requirements with ✅ / ⚠️ icons per item.
- If any warnings, small amber note "بعض متطلباتك لا تتطابق تمامًا".
- CTA row: ghost "إلغاء", primary "متابعة".

Sheet 2 — Add materials
- Heading "أضف موادك".
- Cover-note multiline input (300 char).
- "اختر من معرضك" 3×2 thumbnail grid with checkable tiles (up to 5).
- Optional self-tape upload tile (60s max).
- Primary "متابعة".

Sheet 3 — Review & submit
- Summary card: role name, attached items count, cover note preview.
- Trust microcopy "المنتج سيرى ملفك الشخصي والمواد المختارة أعلاه".
- Primary "أرسل التقديم".

Plus a 4th full-screen success state: big animated-style checkmark at the top, heading "تم الإرسال ✅", "ما التالي" 3-step illustrated list, footer link "عرض تطبيقاتك".
```

---

## Prompt 13 — Messages (Inbox + Thread)

```
Two mobile mockups side by side.

Inbox
- Search bar top.
- Segmented tabs: الكل · غير مقروء · المقابلات · محجوبة.
- Thread rows: circular avatar with presence dot, name + blue verified tick, truncated last message, timestamp, unread count pill.
- One row swiped open to reveal red "كتم" and amber "أرشف" actions.

Thread
- Top bar: counterparty avatar + name + verified tick + presence, kebab menu.
- Directly below header: a dismissible info banner "🔒 تواصلك محمي — لا تشارك أرقامًا قبل تأكيد الحجز".
- Message bubbles in RTL: text, an image thumbnail, a voice-note bubble with waveform, a shared role-card inline, a PDF file card.
- Compose bar at the bottom: attachment +, multiline input placeholder "اكتب رسالة...", mic icon, send button.
- Include a second variant of the thread where the user has typed a phone number — a small inline toast appears over the compose bar: "الأرقام محجوبة قبل تأكيد الحجز".
```

---

## Prompt 14 — Applications & Bookings Dashboard

```
One mobile mockup: a talent user's "نشاطي" dashboard.

- Top segmented control: تطبيقاتي · القائمة القصيرة · الحجوزات · مرفوضة.
- Applications tab shown active: list of 4 cards, each with project thumbnail, role title, producer name, a status pill (قيد المراجعة / تحت النظر / مُدرج في القائمة القصيرة) color-coded, and "تقدمت منذ 3 أيام" caption.
- Render a second variant with Bookings tab active: cards show a shoot-date countdown badge (D-3), location with a small map pin, primary "عرض تفاصيل الحجز" CTA.
- Render a third variant with Shortlisted tab: top card has a celebratory mint-green banner "🎉 تمت ترقيتك للقائمة القصيرة" and a primary "أكد توفرك" CTA inline.

For producers, produce a mirror-image screen titled "المرشحون" with tabs: تقدموا · القائمة القصيرة · محجوزون · مرفوضون. Use the same visual rhythm.
```

---

## Prompt 15 — Booking Confirmation & Coordination

```
One mobile mockup, long scroll.

- Top success banner: mint-green surface, big check icon, "تم تأكيد الحجز".
- Project summary card: poster, title, role, producer, talent — all on one surface.
- Schedule card: call-time, wrap-time, shoot dates, location with an embedded map thumbnail and "افتح في الخرائط" button.
- Contact card (UNMASKED now for both parties): phone row, email row, WhatsApp button. Emphasize that these are now visible — small note "تمت إتاحة التواصل بعد التأكيد".
- Pre-production checklist card: wardrobe notes, items to bring, call-sheet PDF download tile.
- Payment reminder banner (soft amber): "جميع المدفوعات تتم خارج المنصة — احرص على اتفاق كتابي" — non-dismissible, informational only.
- Event timeline at the bottom: تم التقديم → الترشيح → التأكيد → يوم التصوير — current step highlighted blue.
- Small "أبلغ عن مشكلة" text link at the very bottom.
```

---

## Prompt 16 — Ratings & Reviews (Post-Project)

```
Three sequential bottom-sheet screens + one confirmation screen.

Sheet 1 — Overall rating
- Question "كيف كانت تجربتك مع منى؟"
- Large 5-star row, tappable.

Sheet 2 — Detailed
- Shown only for ≥ 3 or ≤ 2 stars.
- Chip grid "ما الذي سار جيدًا؟" (pick up to 3): احترافية، الالتزام بالمواعيد، جودة الأداء، التواصل، الإعداد.
- Optional sliders for specific dimensions.

Sheet 3 — Written review
- Multiline input, 500 char counter.
- "عام / خاص" toggle.
- Primary "أرسل المراجعة".

Confirmation screen
- Hero illustration, "شكرًا لك — مراجعاتك تبني سمعة المنصة".
- Link "عرض ملفك".

Also render a "Review received" notification state shown on the recipient's home: a small card with a blurred review preview and "افتح لقراءة المراجعة" CTA.
```

---

## Prompt 17 — Profile (Self View) & Settings

```
One mobile mockup.

- Hero strip: portrait avatar, name with verified tick, "عرض كمنتج يراه" toggle, edit icon.
- KPI row: circular completeness ring (78%), applications count, bookings count, rating.
- Action cards (stacked):
  - "أكمل ملفك (+22%)" with missing-fields list preview.
  - "وثّق هويتك" trust CTA.
  - "روّج ملفك — Premium" gradient upsell, subtle.
- Settings list rows with icons + chevrons: معرض الأعمال، التطبيقات والحجوزات، إعدادات الإشعارات، الخصوصية وقواعد إخفاء التواصل، اللغة (toggle AR/EN inline), المظهر (system/light/dark), المساعدة، الشروط والسياسة، حقوق البيانات.
- Danger-colored "تسجيل الخروج" row.
- Tiny "حذف الحساب" link at the very bottom.
```

---

## Prompt 18 — Verification Center

```
One mobile mockup.

- Top: current-tier badge (None / Basic / Verified / Premium Verified) with a short explainer line.
- Vertical stack of tier cards for TALENT users:
  1. Phone verified — auto-complete, green check.
  2. ID verified — Egyptian national ID upload, shows expected 24–48h turnaround.
  3. Portfolio verified — upload call sheets or producer references.
  4. Syndicate membership — optional, syndicate card upload.
- Also render a producer variant in a second column: Commercial Registry, Tax Card, Chamber of Commerce, Professional License.
- Footer banner: "وثائقك مشفرة وتُحذف بعد التحقق — متوافق مع قانون حماية البيانات المصري."

Visual tone: heavy on lock and shield iconography, calm microcopy, zero gamification — this is a trust surface.
```

---

## Prompt 19 — Notifications Center

```
One mobile mockup.

- Top bar: "الإشعارات" heading, "تعليم الكل كمقروء" link trailing, filter icon.
- Segmented tabs: الكل · الفرص · التطبيقات · الرسائل · النظام.
- Grouped by time with subtle section headers: اليوم · أمس · هذا الأسبوع · أقدم.
- Row variants with distinct color accents:
  - 🎬 فرصة جديدة تناسبك — primary blue accent.
  - ⭐ تمت ترقيتك للقائمة القصيرة — success green, stronger emphasis.
  - 💬 رسالة جديدة من أحمد — neutral.
  - ✅ تم تأكيد حجزك — full-card mint background.
  - 🧾 تم توثيق حسابك — calm neutral.
  - 📝 وصلتك مراجعة جديدة — with a "عرض" trailing button.
  - 🎁 عرض منصة محدود — subtle, dismissible.
- Each row: icon, title, preview, timestamp, small blue unread dot.

Render the "all caught up" empty state as a variant: simple illustration, "🎉 أنت على اطلاع بكل شيء".
```

---

## Prompt 20 — Safety, Reporting & Dispute Flow

```
Three-step bottom-sheet flow + confirmation.

Sheet 1 — Reason
- Heading "ساعدنا على فهم المشكلة".
- Radio list:
  - محتوى مسيء / مضايقة
  - تواصل خارج المنصة قبل التأكيد
  - انتحال هوية / حساب مزور
  - مخالفة سن العمل
  - محتوى غير لائق
  - مشكلة تتعلق بدفع خارج المنصة
  - أخرى (اكتب بنفسك)

Sheet 2 — Details
- Multiline description (1000 char).
- Evidence attachment tiles (up to 5).
- "احجب المستخدم أيضًا" toggle.

Sheet 3 — Review & submit
- Summary, expected response within 24h, a preview case ID chip.
- Primary "أرسل البلاغ".
- Footer link to "موارد السلامة".

Confirmation screen
- Case ID displayed, "سيتواصل معك فريق الثقة والسلامة خلال 24 ساعة".

Also render a small alternate state: the reported party's home with a discreet top-banner "حسابك قيد المراجعة" and a link to learn more.
```

---

## Prompt 21 — Dark Mode Pass

```
Take three already-approved screens from this project — Home (Talent), Role Detail, Messages Thread — and produce their dark-mode variants. Place each light + dark pair side-by-side on one canvas for visual QA.

Dark tokens:
- Surface #0F141A, elevated #1A2028, ink #F4F7FA, ink-muted #B3BCC7, hairline #232A33.
- Primary blue stays #246BFD.
- Warnings desaturate slightly (#FBBF24 / #EF4444).
- Replace drop shadows with subtle top-light highlights.

Audit and annotate visually any element that fails WCAG AA contrast in dark mode.
```

---

## Iteration Prompts (use as follow-ups on any screen)

- "Tighten hierarchy — the CTA is competing with the hero. Quiet the hero, amplify the CTA."
- "Show this screen's empty state, loading state, and error state side-by-side."
- "Convert this to the producer persona — adjust copy, CTAs, and what is masked vs revealed."
- "This feels templatey. Apply an editorial-magazine direction: scale contrast, overlapping blocks, confident typography, subtle grain on the hero."
- "Mirror for RTL and verify every directional icon is flipped."
- "Swap placeholder portraits for diverse Egyptian casting-headshot style images."
- "Increase whitespace by one spacing step across the whole screen."

---

## Handoff Checklist

- [ ] 20 screens rendered in Arabic RTL as primary.
- [ ] Dark-mode variants for the top 10 most-used screens.
- [ ] Empty / loading / error states for feeds, search, messages, applications.
- [ ] Anti-leakage UX visible on Talent Profile, Messages, and pre-booking states.
- [ ] Verification badges consistently placed and colored.
- [ ] Off-platform payment disclaimer shown on Booking Confirmation.
- [ ] WCAG AA contrast passed across both themes.
- [ ] Exported as PDF for internal review and pushed to Canva for stakeholder markup.
