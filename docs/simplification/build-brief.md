# ON-SET simplification phase — build brief (Dec 18, 2026)

Plan + mockups: design canvas "ON-SET simplification phase"
(canvas: https://claude.ai/artifact/JcQKeKL5exRAwat3MCsmY8 ; screens are also described in words at the end of this brief; Main.dc.html = plan, Glass.dc.html = glass review,
ProducerProjects / ProjectBoard / TalentToday / LogoPicker / InviteSheet = phone screens 390x844, ON-SET design-system tokens).

## Hard limits (Mario's)
- PRs only. Do NOT merge anything. Backend + admin PRs target `feat/production-round-4-set3`. Mobile PRs target `main` (do not merge).
- No production deploy, no TestFlight, no EAS/native build, no `terraform apply`, no migrations run against any shared/prod DB,
  no R2/object deletion run anywhere real. Write the code and scripts; running them waits for the held production deploy.
- Self-tape is removed WITH its data (Mario: "remove the entire feature with their data with no worries we still in development phase").
  That data removal ships only with the held production deploy.
- UI: follow the ON-SET design system and Apple's latest HIG incl. iOS 27 (not only iOS 26). Keep iOS and Android consistent:
  share layout/colours/type/components; only floating chrome differs (glass on iOS 26+, solid on Android / Reduce Transparency).
- Open PRs #48 (mobile auth), backend #36/#37 are unmerged: base your work so it doesn't conflict where avoidable; note overlaps in the PR.
- One PR per numbered step per repo (small PRs are fine). Report each PR (number, head, CI) back to session_012kB3q2WE8qcBrnoaSJM7aF.

## Order of work
### 1. Invite to apply knows who applied + company logo
Invite (backend + mobile):
- Today mobile shows "Invite to apply" on app/profiles/talent/[id]/index.tsx with no conditions; backend refuses with 403 INVITATION_NOT_ALLOWED and
  the app shows a generic toast. Backend already has GET /v1/invitations/sent?talentId=&roleId= (never called by mobile).
- Backend: one call that returns, for one talent, every open role of the calling producer with relation APPLIED | INVITED | NONE
  (+ applicationId when APPLIED, invitedAt when INVITED). Make the 403 carry a reason (ALREADY_APPLIED / ALREADY_INVITED).
- Mobile: InviteToApplySheet shows applied roles as "Applied · View" (opens the application), invited roles as "Invited <day>" (not selectable),
  others selectable. When every open role is applied to or invited, the profile shows "Applied" in place of the invite button (InviteSheet mockup).
  Specific error copy instead of the generic toast. en + ar strings.
Logo (mobile only):
- Replace src/screens/producer/ProducerLogoRow.tsx (72pt square + "Add a logo" text link) with a 112pt rounded mark (initials of company name
  when empty) + camera badge, tap → system action sheet: Choose from photos, Take photo, and Remove logo only when a logo is set
  (see LogoPicker mockup; same idea as talent AvatarPicker). Keep the upload flow (upload-logo.ts, POST /producers/me/logo-url, PATCH logoKey).
  Take photo must not depend on expo-camera (it is removed in step 3) — use the image picker's camera.

### 2. Blocking after a booking (backend + mobile)
Today: only talent can block a producer; block-cascade leaves ACCEPTED bookings untouched ("contract open question 1"), thread closes,
producer gets 404 on the talent profile, but cancel / mark complete / accept / attestPayment never check the block and counts still include it.
New rule (approved with the plan):
- Block before the shoot ends → the booking is cancelled (reason BLOCKED). Producer is told neutrally that the booking was cancelled.
  Booking whose shoot already ended → stays as it is, read only.
- After a block, NO booking action works for either side: cancel, complete, accept, attestPayment, rating/review, view profile.
  Backend enforces this on every booking endpoint (403 with a clear code). Blocked/cancelled bookings don't count as booked anywhere.
- Thread: add a field so the app knows the thread is closed because of a block. Talent sees "You blocked this producer";
  producer sees "This conversation is closed" (do not reveal the block to the producer).
- Mobile: hide BookingOfferCard actions and the context bar "View profile" in a closed thread; block sheet copy
  `block.sheet.happens.bookingsStay` ("Confirmed bookings stay as they are.") → warns that an upcoming booking with them will be cancelled
  (backend exposes whether one exists). en + ar.
- Producers still can't block.

### 3. Self-tape out, with its data (backend + mobile + admin mirrors)
Tape is NOT an application status (ApplicationStatus = SUBMITTED/SHORTLISTED/REJECTED/BOOKED/WITHDRAWN); state lives in TapeRequest,
Application.hasTape, ClientLink.includeTapes and 4 TAPE_* NotificationType values.
Backend: remove src/modules/tape/ (controller, service, repository, tape-retention cron), TapeRequest model, Application.hasTape,
ClientLink.includeTapes, TAPE_* notification types (delete those notification rows first), ordering by hasTape in application.repository,
touch points in booking.repository, project.service close, block-cascade, account-closure, hub, notification + messaging listeners,
client-link public page; contract fields withTape / tapesRequested. Prisma migration drops the table/columns.
R2: a deploy-time step/script that deletes all stored tape objects BEFORE the table is dropped (keys come from the table) — written, not run.
Infra: remove the tape-retention job in scheduler.tf and its WAF rule (PR only, no apply).
Mobile: delete app/(tabs)/tapes.tsx, app/tapes/record/[id].tsx, app/tapes/review/[id].tsx, app/tape-requests/[id].tsx,
app/tape-requests/sides/[id].tsx, src/screens/tape/*, src/lib tape-client, upload-tape, take-store, tape-draft-store, tape-dates, tape-reel,
video-duration, shared dto/constants/enums; remove the Tapes segment (applications.tsx), tape due/tapes requested (hub.tsx), timeline entries,
"Request self-tape" in app/applications/[id].tsx, threads quick action, compare tape row, hasTape chip, ProducerToday tapes row,
project-stats withTape, client-links includeTapes, status-tones, session clearTapeDrafts, ~195 en / ~238 ar keys.
Remove expo-camera (only the tape studio used it) and expo-file-system if nothing else needs it; keep expo-video and the Reel components.
Old notifications / deep links to tape routes open Applications instead.
Admin: only mirrored shared files.

### 4. Producer: one Projects tab (mobile, small backend if needed)
Producer tabs become Projects · Talent · Messages · Account (Bookings tab retired; its route becomes a redirect; bookings/[id] stays reachable).
Projects tab = "Needs you" list (new applicants per role, offers waiting on talent, bookings to mark complete) + Live / Drafts / Finished
segment + project cards (ProducerProjects mockup). Project page = applicants board with segments New · Shortlist · Offers · Booked, role picker,
sort in "…" menu, swipe right to shortlist / left for Not this time (ProjectBoard mockup) — folds in app/projects/[id]/applications.tsx and the per-project bookings.
Bookings must appear in exactly one place per project. A backend summary endpoint for "Needs you" is fine if the current hub data isn't enough.

### 5. Talent Today (mobile)
app/(tabs)/hub.tsx becomes one ordered list (TalentToday mockup): offer waiting first (card with amber "View offer"), Up next
(upcoming bookings/dates), Roles for you. No tape rows. The Apps tab keeps Applied and Invitations (Tapes segment gone in step 3).

### 6. Glass trim (mobile)
Studio glass buttons are gone with self-tape. With the Tapes and Bookings hidden tabs retired, re-check whether the tab bar can move to the
system NativeTabs (only if remaining hidden routes still work); keep the iOS 26+ glass / older-iOS blur / solid Android behaviour.
No glass on content (cards, rows, offer, status tags, amber button), no glass on glass. Check against iOS 27 HIG.

## Mockup screens in words (iPhone 390x844, ON-SET tokens: bg #F6F5F3, cards #FFFFFF, text #121212/#5A5650, borders #E4E2DE, amber #E8A33D with amber text #8A5600, green #0D6E4B; IBM Plex Sans, titles Plex Sans Condensed)
- Producer Projects tab: large title "Projects". "Needs you" white card with 3 rows, each with a leading avatar stack or icon and a chevron:
  "12 new applicants · Lead · Summer juice ad" (avatars SA, MK, +10); "2 offers waiting for a reply · Sent Tue and Wed · Summer juice ad";
  "Shoot tomorrow, 7:00 AM · Mona Adel · Lead · Giza". Then a segmented control "Live 3 · Drafts 1 · Finished 4". Then project cards:
  square monogram (AD / TV), title "Summer juice ad", amber "3 new" badge, "Commercial · 12–14 Jan · Giza", footer "24 applied · 5 shortlisted · 2 booked".
  Floating 4-item tab bar: Projects · Talent · Messages · Account.
- Project board (opens from a project card / Needs you row): back "Projects", role title "Lead" with pull-down to switch role,
  subtitle "Summer juice ad · 12–14 Jan · Giza", "…" menu (sort, deadline, address, client links). Segments "New 12 · Shortlist 5 · Offers 2 · Booked 2".
  Rows: round headshot (initials placeholder), name, "24 · Cairo · Strong match", verified tick where verified, trailing status text
  (Shortlisted amber, Waiting grey, Booked green). Offers rows "Sent Tue · 12–14 Jan". Booked rows show the shoot day "Sun 12 Jan, 7:00 AM · Giza".
  Hint line under list per segment: New "Swipe right to shortlist, left for Not this time."; Shortlist "Tap a person to make an offer.";
  Offers "Offers move to Booked when the talent accepts."; Booked = replaces the old Bookings tab, one project at a time.
- Talent Today: large title "Today". Offer card on top: "Offer · answer by Fri 9 Jan", "Lead in Summer juice ad", "EGP 4,000 / day · 12–14 Jan · Giza",
  full-width amber "View offer" button. "Up next" card with rows: "Shoot Sun 4 Jan, 8:00 AM · Extra · Phone launch · Zamalek";
  "2 invitations to apply · In Apps · Ramadan series, Music video"; "Add 2 photos to your profile · Producers see full profiles first".
  "Roles for you" + "See all": "Mother · Ramadan series · Strong match · Cairo", "Dancer · Music video · Good match · Giza".
  Tab bar: Today · Roles · Apps · Messages · Profile. Order of the list = what needs the talent first.
- Company logo (Company profile edit screen, Cancel / Save): centered 112pt rounded-square mark showing initials "NS" when empty,
  small camera badge bottom-right. Caption "Tap to add your logo. Until then, your initials show." Fields Company name, Type below.
  Tap opens the system action sheet titled "Company logo": Choose from photos, Take photo, Cancel. "Remove logo" is added only when a logo is set.
- Invite to apply sheet (from a talent profile, e.g. "Salma Adel"): Cancel / "Invite to apply" / Send. Grouped by project
  ("Summer juice ad": Lead shows "Applied · View" not selectable; Mother selectable. "Music video": Dancer shows "Invited Mon" not selectable;
  Lead singer selectable). Footnote: "Roles this talent already applied to or was invited to can't be picked. When every open role is taken,
  the profile shows "Applied" in place of the invite button."
