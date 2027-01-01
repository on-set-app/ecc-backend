export const ErrorCodes = {
  // Generic
  NOT_FOUND: "NOT_FOUND",
  FORBIDDEN: "FORBIDDEN",
  UNAUTHORIZED: "UNAUTHORIZED",
  VALIDATION_FAILED: "VALIDATION_FAILED",
  CONFLICT: "CONFLICT",
  RATE_LIMITED: "RATE_LIMITED",
  INTERNAL_ERROR: "INTERNAL_ERROR",

  // Auth
  OTP_INVALID: "OTP_INVALID",
  OTP_EXPIRED: "OTP_EXPIRED",
  OTP_TOO_MANY_ATTEMPTS: "OTP_TOO_MANY_ATTEMPTS",
  // A new code was asked for inside the resend cooldown; params.retryAfterSeconds.
  OTP_RESEND_COOLDOWN: "OTP_RESEND_COOLDOWN",
  // The code was right but no account uses this email and the request had no
  // signup block (name + consent). The code stays usable for the retry.
  SIGNUP_REQUIRED: "SIGNUP_REQUIRED",
  // Round 4 (A1): the code was right and the request had a signup block, but
  // the email already has a finished account; params.role ("TALENT" |
  // "PRODUCER") is that account's role. The code stays usable, so the app can
  // sign in with it.
  ACCOUNT_EXISTS: "ACCOUNT_EXISTS",
  // PUT /me/phone: the number is already on another account.
  PHONE_IN_USE: "PHONE_IN_USE",
  // Round 4: email + password and Apple/Google sign-in
  // (docs/round-4/AUTH-CONTRACT.md).
  //   EMAIL_IN_USE        409 password sign-up (or a new Apple/Google
  //                       account) with an email any account already uses.
  //   WEAK_PASSWORD       400 the new password breaks the policy (8–128
  //                       characters, not only spaces); params.reason
  //                       TOO_SHORT | TOO_LONG | BLANK, minLength, maxLength.
  //   INVALID_CREDENTIALS 401 password login: unknown email, wrong password,
  //                       or an account with no password (one answer for
  //                       all, and for an admin's email).
  //   ACCOUNT_NOT_FOUND   404 Apple/Google sign-in (intent "signin") that
  //                       matches no account.
  //   RESET_TOKEN_INVALID 400 reset link unknown or already used.
  //   RESET_TOKEN_EXPIRED 400 reset link unused but past its 60 minutes.
  //   SOCIAL_TOKEN_INVALID 401 the Apple/Google token failed verification;
  //                       params.reason EXPIRED | NONCE_MISMATCH | INVALID.
  //   AUTH_PROVIDER_NOT_CONFIGURED 503 Apple/Google sign-in is not set up on
  //                       this server (APPLE_CLIENT_IDS / GOOGLE_CLIENT_IDS).
  //   AUTH_PROVIDER_UNAVAILABLE    503 the provider's signing keys could not
  //                       be fetched; retry later.
  //   SOCIAL_EMAIL_UNVERIFIED 409 Apple/Google sign-in with no linked
  //                       identity whose token carries no email the provider
  //                       vouches for: nothing is linked or created; the app
  //                       sends the user to email sign-in.
  //   AUTH_BUSY           503 too many password checks queued on this
  //                       server; retry in a moment.
  EMAIL_IN_USE: "EMAIL_IN_USE",
  WEAK_PASSWORD: "WEAK_PASSWORD",
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  ACCOUNT_NOT_FOUND: "ACCOUNT_NOT_FOUND",
  RESET_TOKEN_INVALID: "RESET_TOKEN_INVALID",
  RESET_TOKEN_EXPIRED: "RESET_TOKEN_EXPIRED",
  SOCIAL_TOKEN_INVALID: "SOCIAL_TOKEN_INVALID",
  AUTH_PROVIDER_NOT_CONFIGURED: "AUTH_PROVIDER_NOT_CONFIGURED",
  AUTH_PROVIDER_UNAVAILABLE: "AUTH_PROVIDER_UNAVAILABLE",
  SOCIAL_EMAIL_UNVERIFIED: "SOCIAL_EMAIL_UNVERIFIED",
  AUTH_BUSY: "AUTH_BUSY",
  REFRESH_TOKEN_INVALID: "REFRESH_TOKEN_INVALID",
  REFRESH_TOKEN_REUSED: "REFRESH_TOKEN_REUSED",
  PROFILE_LOCKED_ROLE_SWITCH: "PROFILE_LOCKED_ROLE_SWITCH",
  // UX phase B1 (docs/ux-phase/B1-sign-in.md):
  //   RESET_CODE_INVALID      400 password reset with a 6-digit code: wrong,
  //                           expired, used, replaced or used-up code, or an
  //                           address with no account that can reset (one
  //                           answer for all).
  //   EMAIL_ALREADY_VERIFIED  409 a verification code was asked for an
  //                           account whose email counts as verified.
  //   ACCOUNT_TYPE_REQUIRED   403 an account with no type yet on a route that
  //                           needs one (talent, producer or both).
  //   ACCOUNT_TYPE_ALREADY_SET 409 POST /auth/account-type with a different
  //                           type than the one set; params.type.
  //   ACCOUNT_TYPE_UNAVAILABLE 403 POST /auth/account-type with a type that
  //                           is not open yet; params.type.
  RESET_CODE_INVALID: "RESET_CODE_INVALID",
  EMAIL_ALREADY_VERIFIED: "EMAIL_ALREADY_VERIFIED",
  ACCOUNT_TYPE_REQUIRED: "ACCOUNT_TYPE_REQUIRED",
  ACCOUNT_TYPE_ALREADY_SET: "ACCOUNT_TYPE_ALREADY_SET",
  ACCOUNT_TYPE_UNAVAILABLE: "ACCOUNT_TYPE_UNAVAILABLE",

  // Talent
  TALENT_COMPLETENESS_TOO_LOW: "TALENT_COMPLETENESS_TOO_LOW",
  TALENT_PROFILE_EXISTS: "TALENT_PROFILE_EXISTS",
  TALENT_MINOR_CONSENT_REQUIRED: "TALENT_MINOR_CONSENT_REQUIRED",
  // 404 on a talent profile read by id (GET /v1/talents/:id,
  // /v1/public/talents/:id and its /credits) when a signed-in producer opens
  // a profile that exists but is not available to them: the talent hid it,
  // withdrew, blocked them or was hidden by moderation. Neutral on purpose:
  // it never says which. A missing or deleted id stays NOT_FOUND, and every
  // other reader (and every share-slug read) gets NOT_FOUND.
  TALENT_PROFILE_UNAVAILABLE: "TALENT_PROFILE_UNAVAILABLE",

  // Producer
  PRODUCER_NOT_APPROVED_FOR_SEARCH: "PRODUCER_NOT_APPROVED_FOR_SEARCH",
  PRODUCER_PROFILE_EXISTS: "PRODUCER_PROFILE_EXISTS",

  // Project
  PROJECT_NOT_OWNED: "PROJECT_NOT_OWNED",
  PROJECT_ROLES_FROZEN: "PROJECT_ROLES_FROZEN",
  // UX phase B6: project team (docs/ux-phase/B6-project-team.md).
  //   PROJECT_PERMISSION_DENIED  403 a team member's permission does not
  //                              allow the action; params.permission,
  //                              params.action (ProjectAction).
  //   PROJECT_TEAM_FULL          409 members + pending invites would pass
  //                              PROJECT_TEAM_MAX; params.max.
  //   PROJECT_INVITE_EXISTS      409 a live pending invite already exists for
  //                              the email; params.inviteId.
  //   PROJECT_MEMBER_EXISTS      409 the email (or the caller accepting) already
  //                              has access; params.permission.
  //   PROJECT_INVITE_NOT_PENDING 409 the invite was answered, revoked or has
  //                              expired; params.status.
  //   PROJECT_INVITE_SEND_LIMIT  429 invite email caps; params.reason DAILY |
  //                              COOLDOWN | MAX_SENDS, max?, retryAfterSeconds?.
  //   PROJECT_OWNER_UNAVAILABLE  403 the project's owner is suspended or their
  //                              company is hidden by moderation: members
  //                              may read, not act; params.action.
  //   PROJECT_INVITE_EMAIL_UNVERIFIED 403 the owner must prove their own
  //                              sign-in email before inviting.
  PROJECT_PERMISSION_DENIED: "PROJECT_PERMISSION_DENIED",
  PROJECT_TEAM_FULL: "PROJECT_TEAM_FULL",
  PROJECT_INVITE_EXISTS: "PROJECT_INVITE_EXISTS",
  PROJECT_MEMBER_EXISTS: "PROJECT_MEMBER_EXISTS",
  PROJECT_INVITE_NOT_PENDING: "PROJECT_INVITE_NOT_PENDING",
  PROJECT_INVITE_SEND_LIMIT: "PROJECT_INVITE_SEND_LIMIT",
  PROJECT_OWNER_UNAVAILABLE: "PROJECT_OWNER_UNAVAILABLE",
  PROJECT_INVITE_EMAIL_UNVERIFIED: "PROJECT_INVITE_EMAIL_UNVERIFIED",

  // Application
  APPLICATION_EXISTS: "APPLICATION_EXISTS",
  APPLICATION_NOT_ALLOWED: "APPLICATION_NOT_ALLOWED",
  // QA 2026-11-02: state conflicts are 409s with a code that says which
  // state, not a 403 that reads as "you may not".
  APPLICATION_INVALID_TRANSITION: "APPLICATION_INVALID_TRANSITION",
  // The role stopped taking work: project not PUBLISHED, role closed, apply
  // deadline or shoot passed, or the producer's account is gone/suspended.
  ROLE_NOT_OPEN: "ROLE_NOT_OPEN",
  // ON-SET 2 (R-16): the producer's private notes on one applicant are full
  // (APPLICATION_NOTES_MAX_PER_APPLICATION). Delete one to add another.
  APPLICATION_NOTE_LIMIT: "APPLICATION_NOTE_LIMIT",
  // Round 4 simplification 02: 403 on a producer's change to an application
  // (shortlist, un-shortlist, reject, a new private note) while its talent
  // has blocked that producer. Neutral on purpose, like BOOKING_CLOSED: it
  // never says why the application is closed.
  APPLICATION_CLOSED: "APPLICATION_CLOSED",

  // Booking (Sprint 5)
  BOOKING_NOT_ALLOWED: "BOOKING_NOT_ALLOWED",
  BOOKING_INVALID_TRANSITION: "BOOKING_INVALID_TRANSITION",
  BOOKING_ACTIVE_CONFLICT: "BOOKING_ACTIVE_CONFLICT",
  // The application is no longer SHORTLISTED (withdrawn, rejected, passed).
  BOOKING_APPLICATION_NOT_BOOKABLE: "BOOKING_APPLICATION_NOT_BOOKABLE",
  // Accepting would put more talent on the role than its headcount.
  BOOKING_ROLE_FULL: "BOOKING_ROLE_FULL",
  // Round 4 simplification 02: 403 on every booking action (offer, accept,
  // decline, cancel, complete, paid attestation, rating) while the booking's
  // talent has blocked its producer. Same answer for both sides, and neutral
  // on purpose: it never says why the booking is closed.
  BOOKING_CLOSED: "BOOKING_CLOSED",

  // Messaging (Sprint 6)
  THREAD_MUST_BE_PRODUCER_INITIATED: "THREAD_MUST_BE_PRODUCER_INITIATED",
  THREAD_CLOSED: "THREAD_CLOSED",
  MESSAGE_BLOCKED: "MESSAGE_BLOCKED",
  // QA 2026-11-02: the body was nothing but contact details (422, the body
  // is the problem), and a block between the two parties (403).
  MESSAGE_ONLY_CONTACT: "MESSAGE_ONLY_CONTACT",
  THREAD_BLOCKED: "THREAD_BLOCKED",
  // UX phase B2: 400 on a send whose replyToMessageId cannot be replied to;
  // params.reason NOT_IN_THREAD (unknown id or another thread's message, one
  // answer for both) | SYSTEM_MESSAGE (ReplyTargetRefusalReasonValues).
  REPLY_TARGET_INVALID: "REPLY_TARGET_INVALID",
  // Update 5 (edit and delete your own message):
  //   404 MESSAGE_NOT_FOUND — no such message in this thread (another
  //       thread's message gets the same answer).
  //   403 MESSAGE_NOT_YOURS — someone else's message, or a SYSTEM line.
  //   409 MESSAGE_EDIT_WINDOW_CLOSED — an edit more than
  //       MESSAGE_EDIT_WINDOW_MINUTES after sending; params.editableUntil
  //       (when it closed) and params.reason EXPIRED, or MODERATED for a
  //       message a moderator has hidden (never editable).
  //   409 MESSAGE_DELETED — an edit of a deleted message.
  MESSAGE_NOT_FOUND: "MESSAGE_NOT_FOUND",
  MESSAGE_NOT_YOURS: "MESSAGE_NOT_YOURS",
  MESSAGE_EDIT_WINDOW_CLOSED: "MESSAGE_EDIT_WINDOW_CLOSED",
  MESSAGE_DELETED: "MESSAGE_DELETED",

  // Reviews (Sprint 8)
  REVIEW_NOT_ELIGIBLE: "REVIEW_NOT_ELIGIBLE",
  REVIEW_ALREADY_EXISTS: "REVIEW_ALREADY_EXISTS",

  // Invitations (Sprint 10)
  // No longer returned by POST /v1/invitations (round 4): an already-invited
  // pair is 403 INVITATION_NOT_ALLOWED with params.reason ALREADY_INVITED.
  INVITATION_EXISTS: "INVITATION_EXISTS",
  // 403; params.reason ROLE_NOT_OPEN | ALREADY_APPLIED | ALREADY_INVITED
  // (InvitationRefusalReasonValues, dto/invitation.ts).
  INVITATION_NOT_ALLOWED: "INVITATION_NOT_ALLOWED",
  INVITATION_NOT_PENDING: "INVITATION_NOT_PENDING",

  // Media
  MEDIA_UPLOAD_MISMATCH: "MEDIA_UPLOAD_MISMATCH",
  MEDIA_LIMIT_REACHED: "MEDIA_LIMIT_REACHED",
  MEDIA_NOT_OWNED: "MEDIA_NOT_OWNED",
  MEDIA_CONTENT_TYPE_UNSUPPORTED: "MEDIA_CONTENT_TYPE_UNSUPPORTED",
  MEDIA_TOO_LARGE: "MEDIA_TOO_LARGE",
  MEDIA_ORDER_INVALID: "MEDIA_ORDER_INVALID",
  MEDIA_PRIMARY_INVALID_KIND: "MEDIA_PRIMARY_INVALID_KIND",
  MEDIA_CAPTURED_AT_INVALID: "MEDIA_CAPTURED_AT_INVALID",
  MEDIA_SHOWREEL_INVALID_KIND: "MEDIA_SHOWREEL_INVALID_KIND",
  // Talent profile phase (B1).
  //   MEDIA_INTRO_INVALID_KIND      400 POST /media/:id/intro on an IMAGE.
  //   MEDIA_SHOT_TYPE_INVALID_KIND  400 PATCH /media/:id on a VIDEO.
  //   MEDIA_SLOT_FULL               409 a photo past its slot's limit
  //                                 (SHOT_TYPE_LIMITS, or an occupied
  //                                 one-per-slot type on a relabel);
  //                                 params.shotType, params.max.
  MEDIA_INTRO_INVALID_KIND: "MEDIA_INTRO_INVALID_KIND",
  MEDIA_SHOT_TYPE_INVALID_KIND: "MEDIA_SHOT_TYPE_INVALID_KIND",
  MEDIA_SLOT_FULL: "MEDIA_SLOT_FULL",

  // Talent comp-card (ON-SET Phase 4)
  TALENT_EXTERNAL_CREDIT_LIMIT: "TALENT_EXTERNAL_CREDIT_LIMIT",
  // Block list full (BLOCKED_PRODUCERS_MAX): unblock someone to block more.
  TALENT_BLOCK_LIMIT: "TALENT_BLOCK_LIMIT",
  // ON-SET 2 (T-05): the talent already keeps SAVED_SEARCHES_MAX_PER_TALENT
  // saved searches. Delete one to save another.
  SAVED_SEARCH_LIMIT: "SAVED_SEARCH_LIMIT",
  // Talent profile phase (B5): the producer already keeps SAVED_TALENT_MAX
  // saved talent (409, params.max). Unsave one to save another.
  SAVED_TALENT_LIMIT: "SAVED_TALENT_LIMIT",
  // ON-SET 2 (R-18): the project already has CLIENT_LINKS_MAX_ACTIVE_PER_PROJECT
  // active client links. Turn one off to create (or turn on) another.
  CLIENT_LINK_LIMIT: "CLIENT_LINK_LIMIT",
  // More than CLIENT_LINK_MAX_ENTRIES people on one link (409, not 400: the
  // request is well formed, the shortlist is just longer than a link takes).
  CLIENT_LINK_ENTRY_LIMIT: "CLIENT_LINK_ENTRY_LIMIT",
  // A client link can only be made for a project that has gone live and is
  // not deleted or hidden by moderation.
  CLIENT_LINK_PROJECT_NOT_LIVE: "CLIENT_LINK_PROJECT_NOT_LIVE",
  // applicationIds must be distinct, on the chosen role, and not withdrawn.
  CLIENT_LINK_APPLICATIONS_INVALID: "CLIENT_LINK_APPLICATIONS_INVALID",
  // The client page already took CLIENT_LINK_MAX_SUBMISSIONS picks.
  CLIENT_LINK_PICKS_FULL: "CLIENT_LINK_PICKS_FULL",

  // Consent / legal (ON-SET Phase 3)
  CONSENT_VERSION_UNKNOWN: "CONSENT_VERSION_UNKNOWN",
  // UX phase B5: a tick kind that is unknown, or not one this endpoint takes
  // (400, params.field names the item).
  CONSENT_KIND_NOT_ALLOWED: "CONSENT_KIND_NOT_ALLOWED",
  // A tick the action cannot go without is missing (400, params.field names
  // the list). UX phase B8: a GENERAL report's REPORT_GOOD_FAITH; UX phase B7:
  // guardian setup's GUARDIAN_CONSENT. No shipped build sends either request.
  CONSENT_REQUIRED: "CONSENT_REQUIRED",

  // Verification
  VERIFICATION_PENDING_EXISTS: "VERIFICATION_PENDING_EXISTS",
  VERIFICATION_NOT_PENDING: "VERIFICATION_NOT_PENDING",
  // ON-SET Phase 6
  VERIFICATION_KIND_NOT_ALLOWED: "VERIFICATION_KIND_NOT_ALLOWED",
  VERIFICATION_DOCUMENT_MISMATCH: "VERIFICATION_DOCUMENT_MISMATCH",
  VERIFICATION_DOCUMENT_GONE: "VERIFICATION_DOCUMENT_GONE",
  // Round 4 set 2: a producer re-filed a required document whose approval
  // still counts — before the renewal window (the last 30 days of the
  // approval) opens, or after it was already renewed inside it. params:
  // kind, renewableFrom (ISO when the window opens later; null when there is
  // no approval to renew yet or the window is already open).
  VERIFICATION_ALREADY_APPROVED: "VERIFICATION_ALREADY_APPROVED",
  // Follow-up #9: an admin approve/reject refused because Didit decides the
  // row, all 409 (they were bare HTTP_409 before, same status and message).
  //   SANDBOX     approving a producer's Didit check that ran in the sandbox,
  //               which can never verify a producer. Reject it instead.
  //   NOT_PASSED  approving a producer's live Didit check before Didit has
  //               passed it. Rejecting it is allowed at any time.
  //   DECIDES     approving or rejecting a talent's Didit check: Didit's
  //               signed result decides it.
  VERIFICATION_DIDIT_SANDBOX: "VERIFICATION_DIDIT_SANDBOX",
  VERIFICATION_DIDIT_NOT_PASSED: "VERIFICATION_DIDIT_NOT_PASSED",
  VERIFICATION_DIDIT_DECIDES: "VERIFICATION_DIDIT_DECIDES",

  // Trust (ON-SET Phase 6)
  BOOKING_ATTESTATION_NOT_ALLOWED: "BOOKING_ATTESTATION_NOT_ALLOWED",
  BOOKING_ATTESTATION_EXISTS: "BOOKING_ATTESTATION_EXISTS",

  // Project / Role lifecycle (Phase 2)
  PROJECT_NOT_EDITABLE: "PROJECT_NOT_EDITABLE",
  PROJECT_INVALID_TRANSITION: "PROJECT_INVALID_TRANSITION",
  PROJECT_REQUIRES_ROLE: "PROJECT_REQUIRES_ROLE",
  PROJECT_NOT_VISIBLE: "PROJECT_NOT_VISIBLE",
  PRODUCER_NOT_VERIFIED: "PRODUCER_NOT_VERIFIED",
  // Round 4 set 2: an admin tried to put a project live for the first time
  // while its producer's verification is not APPROVED. 409, params.state is
  // the producer's ProducerVerificationState. Re-approving a project that was
  // already live is never refused with this.
  PRODUCER_VERIFICATION_REQUIRED: "PRODUCER_VERIFICATION_REQUIRED",
  PRODUCER_PROFILE_REQUIRED: "PRODUCER_PROFILE_REQUIRED",
  ROLE_NOT_EDITABLE: "ROLE_NOT_EDITABLE",
  ROLE_NOT_DELETABLE: "ROLE_NOT_DELETABLE",
  ROLE_ALREADY_CLOSED: "ROLE_ALREADY_CLOSED",
  // Producer closes / reopens a single role on a live project.
  ROLE_NOT_CLOSABLE: "ROLE_NOT_CLOSABLE",
  ROLE_NOT_REOPENABLE: "ROLE_NOT_REOPENABLE",
  // QA 2026-11-02 (P0): a project that was ever published, or that has any
  // application, keeps its record — the owner closes it instead.
  PROJECT_NOT_DELETABLE: "PROJECT_NOT_DELETABLE",
  // A city must be a taxonomy value belonging to the project's governorate.
  PROJECT_CITY_INVALID: "PROJECT_CITY_INVALID",
  // An ADULT role cannot target anyone under 18.
  ROLE_AGE_BELOW_ADULT: "ROLE_AGE_BELOW_ADULT",
  // A shoot date set in the past. (The apply deadline has its own codes since
  // round 4 — PROJECT_APPLY_DEADLINE_*.)
  PROJECT_DATE_IN_PAST: "PROJECT_DATE_IN_PAST",

  // Apply deadlines (ON-SET Phase 7). PROJECT_DEADLINE_PASSED is no longer
  // thrown — round 4 (G) replaced it with PROJECT_APPLY_DEADLINE_PAST — and
  // stays listed for builds that still map it.
  PROJECT_DEADLINE_PASSED: "PROJECT_DEADLINE_PASSED",
  PROJECT_NOTHING_TO_REOPEN: "PROJECT_NOTHING_TO_REOPEN",
  // Owner rule 2026-12-17: a producer adds roles only until the project's
  // apply deadline (its Cairo day included). 409 on POST
  // /projects/:id/roles once it has passed, on a draft or a live project;
  // params.applyDeadline is the stored deadline (ISO). Moving the deadline
  // (PATCH, or reopen-applications on a live project) allows it again.
  // ProjectView.canAddRoles says it up front.
  PROJECT_ROLE_DEADLINE_PASSED: "PROJECT_ROLE_DEADLINE_PASSED",

  // Shoot dates (ON-SET Phase 8) — required at submit, not at create.
  PROJECT_SHOOT_DATES_REQUIRED: "PROJECT_SHOOT_DATES_REQUIRED",
  // Production round 2 (decision 6): city + governorate, same rule — a draft
  // opens without them, submit refuses a project missing either.
  PROJECT_LOCATION_REQUIRED: "PROJECT_LOCATION_REQUIRED",
  // Production round 4 (G): the apply deadline, same rule again — required at
  // submit (and a live project cannot clear it). PAST: its Cairo day is before
  // today. AFTER_SHOOT: its Cairo day is after the shoot-start day. Checked on
  // create when sent, on update only when the deadline or shoot start moves.
  PROJECT_APPLY_DEADLINE_REQUIRED: "PROJECT_APPLY_DEADLINE_REQUIRED",
  PROJECT_APPLY_DEADLINE_PAST: "PROJECT_APPLY_DEADLINE_PAST",
  PROJECT_APPLY_DEADLINE_AFTER_SHOOT: "PROJECT_APPLY_DEADLINE_AFTER_SHOOT",

  // Project close (ON-SET Phase 9). Close is refused, never destructive:
  // an ISSUED or ACCEPTED booking is work someone is counting on.
  PROJECT_HAS_LIVE_BOOKINGS: "PROJECT_HAS_LIVE_BOOKINGS",

  // Cover image (ON-SET Phase 9). A cover key that does not sit under this
  // project's own prefix is refused — the client hands back a key it was
  // given, never a URL, and never one minted for something else.
  PROJECT_COVER_KEY_INVALID: "PROJECT_COVER_KEY_INVALID",

  // Company logo (ON-SET Phase 9) — same key discipline as the cover.
  PRODUCER_LOGO_KEY_INVALID: "PRODUCER_LOGO_KEY_INVALID",

  // Round 4 set 3: admin-managed producer account types. A label clashes
  // with a live type, or a new type's key with an archived one
  // (params.existingTypeId); a reorder
  // list is not exactly the group's types; a profile's accountTypeKey is
  // unknown, archived or outside its group (params.accountTypeKey,
  // params.accountGroup).
  PRODUCER_ACCOUNT_TYPE_DUPLICATE: "PRODUCER_ACCOUNT_TYPE_DUPLICATE",
  PRODUCER_ACCOUNT_TYPE_STALE_ORDER: "PRODUCER_ACCOUNT_TYPE_STALE_ORDER",
  PRODUCER_ACCOUNT_TYPE_INVALID: "PRODUCER_ACCOUNT_TYPE_INVALID",

  // Admin back-office auth. One generic credentials error on purpose — the
  // response never says which half was wrong. ADMIN_AUTH_REQUIRED is what the
  // mobile doors return when an admin account tries to use them.
  ADMIN_INVALID_CREDENTIALS: "ADMIN_INVALID_CREDENTIALS",
  ADMIN_AUTH_REQUIRED: "ADMIN_AUTH_REQUIRED",

  // Suspension (admin back-office M7). A suspended account can still sign in
  // and read; every write is refused with this code. params carry the reason
  // and the appeal contact so the client can show them.
  ACCOUNT_SUSPENDED: "ACCOUNT_SUSPENDED",
  // Admin tried to suspend an already-suspended account (or unsuspend an
  // active one), or to suspend another admin.
  SUSPENSION_INVALID_TRANSITION: "SUSPENSION_INVALID_TRANSITION",
  // Decision H (2026-09-15): "delete my account" locks the account. Tokens
  // are rejected and the OTP door returns this until an admin restores it or
  // the erasure job removes it.
  ACCOUNT_LOCKED: "ACCOUNT_LOCKED",
  // Update 5: "delete my account" asks the owner to confirm first (password,
  // Apple, Google or an emailed code). REAUTH_FAILED: the confirmation was
  // wrong (a wrong password or code, another Apple/Google account, a token
  // that does not verify). REAUTH_METHOD_UNAVAILABLE: a method this account
  // does not have (GET /v1/me/deletion lists the ones it has).
  // REAUTH_REQUIRED: the old unconfirmed DELETE /v1/me once the server
  // switch ACCOUNT_DELETE_REQUIRE_REAUTH is on.
  REAUTH_FAILED: "REAUTH_FAILED",
  REAUTH_METHOD_UNAVAILABLE: "REAUTH_METHOD_UNAVAILABLE",
  REAUTH_REQUIRED: "REAUTH_REQUIRED",
  // Update 5: the application or offer is on hold while the other person's
  // account deletion can still be undone; nothing on it can change.
  ON_HOLD: "ON_HOLD",
  // Q1.10 (QA A-03): per-email lockout is visible to the operator — after the
  // threshold only, so it is not an enumeration oracle.
  ADMIN_LOGIN_LOCKED: "ADMIN_LOGIN_LOCKED",
  // Q1.8 (QA F-20 / A-01): reports need a real subject that is not the
  // reporter, and a resolution is written once.
  REPORT_SUBJECT_INVALID: "REPORT_SUBJECT_INVALID",
  REPORT_ALREADY_RESOLVED: "REPORT_ALREADY_RESOLVED",
  // Q1.6 (QA F-05/F-07): an upload must exist before it is registered, and
  // a key registers once.
  MEDIA_UPLOAD_MISSING: "MEDIA_UPLOAD_MISSING",
  MEDIA_ALREADY_REGISTERED: "MEDIA_ALREADY_REGISTERED",
  // QA 2026-11-02 (moderation): hide is reversible and written once per
  // state — hiding a hidden subject or unhiding a visible one is a conflict.
  CONTENT_ALREADY_HIDDEN: "CONTENT_ALREADY_HIDDEN",
  CONTENT_NOT_HIDDEN: "CONTENT_NOT_HIDDEN",
  // The owner tried to change the visibility of a profile an admin hid; only
  // an admin can bring it back.
  CONTENT_HIDDEN_BY_MODERATION: "CONTENT_HIDDEN_BY_MODERATION",
  // A booking-attention row is resolved once.
  BOOKING_ATTENTION_RESOLVED: "BOOKING_ATTENTION_RESOLVED",
  // Round 3: admin-managed skills taxonomy. A new skill/group name clashes
  // with an existing one (params.existingSkillId for skills); a skill still
  // stored on talents or roles cannot be hard-deleted (params.talents,
  // params.roles — archive it instead); a section or group with skills
  // cannot be deleted; a reorder list is not exactly the current children.
  SKILL_TAXONOMY_DUPLICATE: "SKILL_TAXONOMY_DUPLICATE",
  SKILL_IN_USE: "SKILL_IN_USE",
  SKILL_TAXONOMY_NOT_EMPTY: "SKILL_TAXONOMY_NOT_EMPTY",
  SKILL_TAXONOMY_STALE_ORDER: "SKILL_TAXONOMY_STALE_ORDER",

  // Talent referral program (docs/referral/CONTRACT.md). POST /auth/role as
  // TALENT (and the POST /talents/me safety net) while the switch is on:
  // REQUIRED — no code sent (or no redemption on file); INVALID — the code
  // cannot be used, params/details { reason, pausedMessage? }; EMAIL_NOT_ALLOWED
  // — a disposable email domain. TAKEN — admin campaign code already exists.
  // REVOKED — admin PATCH tried to change a revoked code's status, or to set
  // REVOKED (that is POST …/revoke).
  REFERRAL_CODE_REQUIRED: "REFERRAL_CODE_REQUIRED",
  REFERRAL_CODE_INVALID: "REFERRAL_CODE_INVALID",
  REFERRAL_CODE_TAKEN: "REFERRAL_CODE_TAKEN",
  REFERRAL_CODE_REVOKED: "REFERRAL_CODE_REVOKED",
  EMAIL_NOT_ALLOWED: "EMAIL_NOT_ALLOWED",
  // Round 4 set 3: admin-managed project types. A new type or group name
  // clashes with an existing one (params.existingTypeId for types,
  // params.existingGroupId for groups); a reorder list is not exactly the
  // current children; a project names a type key that does not exist or is
  // archived (400, params.typeKey, params.archived).
  PROJECT_TYPE_DUPLICATE: "PROJECT_TYPE_DUPLICATE",
  PROJECT_TYPE_STALE_ORDER: "PROJECT_TYPE_STALE_ORDER",
  PROJECT_TYPE_INVALID: "PROJECT_TYPE_INVALID",

  // UX phase B7: guardian-managed minors (docs/ux-phase/B7-guardian-minors.md).
  //   GUARDIAN_ACCOUNT_REQUIRED  403 guardian setup by an account that is not a
  //                              guardian account
  //   GUARDIAN_SETUP_REQUIRED    409 POST /talents/me by a guardian account: its
  //                              profile is made by guardian setup
  //   GUARDIAN_CHILD_AGE_INVALID 400 the child's dob is not under 18, or is in
  //                              the future (params.field = "dob")
  //   CONSENT_REQUIRED           400 a required tick is missing (defined with
  //                              the B5 consent codes above; shared with B8)
  //   ROLE_KID_AGE_RANGE         400 a role for guardian-managed minors needs an
  //                              upper age and ages under 18 (params.field)
  GUARDIAN_ACCOUNT_REQUIRED: "GUARDIAN_ACCOUNT_REQUIRED",
  GUARDIAN_SETUP_REQUIRED: "GUARDIAN_SETUP_REQUIRED",
  GUARDIAN_CHILD_AGE_INVALID: "GUARDIAN_CHILD_AGE_INVALID",
  ROLE_KID_AGE_RANGE: "ROLE_KID_AGE_RANGE",
  // Plans (2026-12-22): PRO will come only from a confirmed app-store
  // purchase (RevenueCat), never from the account itself.
  //   PLAN_PRO_STORE_ONLY        403 PUT /v1/me/plan asked for PRO; nothing is
  //                              written. FREE is still allowed.
  PLAN_PRO_STORE_ONLY: "PLAN_PRO_STORE_ONLY",
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];
