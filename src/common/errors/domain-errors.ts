import { ErrorCodes, type ReplyTargetRefusalReason } from "@shared";

import { AppError, type ErrorParams } from "./app-error";

export class OtpInvalidError extends AppError {
  readonly code = ErrorCodes.OTP_INVALID;
  readonly status = 400;
}

export class OtpExpiredError extends AppError {
  readonly code = ErrorCodes.OTP_EXPIRED;
  readonly status = 400;
}

export class OtpTooManyAttemptsError extends AppError {
  readonly code = ErrorCodes.OTP_TOO_MANY_ATTEMPTS;
  readonly status = 429;
}

export class OtpResendCooldownError extends AppError {
  readonly code = ErrorCodes.OTP_RESEND_COOLDOWN;
  readonly status = 429;
}

export class SignupRequiredError extends AppError {
  readonly code = ErrorCodes.SIGNUP_REQUIRED;
  readonly status = 409;
}

/** Round 4 (A1): signup on a finished account; `params.role` names its role. */
export class AccountExistsError extends AppError {
  readonly code = ErrorCodes.ACCOUNT_EXISTS;
  readonly status = 409;
}

export class PhoneInUseError extends AppError {
  readonly code = ErrorCodes.PHONE_IN_USE;
  readonly status = 409;
}

export class RefreshTokenInvalidError extends AppError {
  readonly code = ErrorCodes.REFRESH_TOKEN_INVALID;
  readonly status = 401;
}

export class RefreshTokenReusedError extends AppError {
  readonly code = ErrorCodes.REFRESH_TOKEN_REUSED;
  readonly status = 401;
}

export class AdminInvalidCredentialsError extends AppError {
  readonly code = ErrorCodes.ADMIN_INVALID_CREDENTIALS;
  readonly status = 401;
}

export class AdminAuthRequiredError extends AppError {
  readonly code = ErrorCodes.ADMIN_AUTH_REQUIRED;
  readonly status = 403;
}

export class AccountSuspendedError extends AppError {
  readonly code = ErrorCodes.ACCOUNT_SUSPENDED;
  readonly status = 403;
}

export class SuspensionInvalidTransitionError extends AppError {
  readonly code = ErrorCodes.SUSPENSION_INVALID_TRANSITION;
  readonly status = 409;
}

export class AccountLockedError extends AppError {
  readonly code = ErrorCodes.ACCOUNT_LOCKED;
  readonly status = 403;
}

/** Update 5: the confirmation for "delete my account" was wrong. */
export class ReauthFailedError extends AppError {
  readonly code = ErrorCodes.REAUTH_FAILED;
  readonly status = 401;

  /**
   * `params.reason` (EMAIL_CODE only): EXPIRED or TOO_MANY_ATTEMPTS when
   * the app should ask for a new code; absent for a wrong proof.
   */
  constructor(params: ErrorParams = {}) {
    super(
      "Confirmation failed",
      "That didn't confirm it's you. Check it and try again.",
      params,
    );
  }
}

/** Update 5: a confirmation method this account does not have. */
export class ReauthMethodUnavailableError extends AppError {
  readonly code = ErrorCodes.REAUTH_METHOD_UNAVAILABLE;
  readonly status = 400;
}

/** Update 5: DELETE /v1/me without a confirmation, once that is required. */
export class ReauthRequiredError extends AppError {
  readonly code = ErrorCodes.REAUTH_REQUIRED;
  readonly status = 403;

  constructor() {
    super(
      "Confirmation required",
      "Update the app to delete your account: it now asks you to confirm.",
    );
  }
}

/**
 * Update 5: an application or offer on hold while the other person's
 * account deletion can still be undone. Nothing on it can change until the
 * account is restored or erased.
 */
export class OnHoldError extends AppError {
  readonly code = ErrorCodes.ON_HOLD;
  readonly status = 409;

  constructor() {
    super("On hold", "This is on hold and can't be changed right now.");
  }
}

export class AdminLoginLockedError extends AppError {
  readonly code = ErrorCodes.ADMIN_LOGIN_LOCKED;
  readonly status = 429;
}

export class ReportSubjectInvalidError extends AppError {
  readonly code = ErrorCodes.REPORT_SUBJECT_INVALID;
  readonly status = 400;
}

export class ReportAlreadyResolvedError extends AppError {
  readonly code = ErrorCodes.REPORT_ALREADY_RESOLVED;
  readonly status = 409;
}

export class ProfileLockedRoleSwitchError extends AppError {
  readonly code = ErrorCodes.PROFILE_LOCKED_ROLE_SWITCH;
  readonly status = 409;
}

export class CompletenessTooLowError extends AppError {
  readonly code = ErrorCodes.TALENT_COMPLETENESS_TOO_LOW;
  readonly status = 403;
}

export class TalentProfileExistsError extends AppError {
  readonly code = ErrorCodes.TALENT_PROFILE_EXISTS;
  readonly status = 409;
}

export class MinorConsentRequiredError extends AppError {
  readonly code = ErrorCodes.TALENT_MINOR_CONSENT_REQUIRED;
  readonly status = 403;
}

/**
 * A producer opened a talent profile by id that exists but is not available
 * to them. 404 like NOT_FOUND, so builds that only read the status behave as
 * before; the code lets the app say "no longer available" instead of
 * "doesn't exist". Never says why (a block included).
 */
export class TalentProfileUnavailableError extends AppError {
  readonly code = ErrorCodes.TALENT_PROFILE_UNAVAILABLE;
  readonly status = 404;
}

/** QA 2026-11-02: visibility is frozen while an admin has the profile hidden. */
export class ContentHiddenByModerationError extends AppError {
  readonly code = ErrorCodes.CONTENT_HIDDEN_BY_MODERATION;
  readonly status = 409;
}

export class ProducerNotApprovedForSearchError extends AppError {
  readonly code = ErrorCodes.PRODUCER_NOT_APPROVED_FOR_SEARCH;
  readonly status = 403;
}

export class ProducerProfileExistsError extends AppError {
  readonly code = ErrorCodes.PRODUCER_PROFILE_EXISTS;
  readonly status = 409;
}

export class MediaLimitReachedError extends AppError {
  readonly code = ErrorCodes.MEDIA_LIMIT_REACHED;
  readonly status = 409;
}

export class MediaNotOwnedError extends AppError {
  readonly code = ErrorCodes.MEDIA_NOT_OWNED;
  readonly status = 403;
}

export class MediaContentTypeUnsupportedError extends AppError {
  readonly code = ErrorCodes.MEDIA_CONTENT_TYPE_UNSUPPORTED;
  readonly status = 415;
}

export class MediaTooLargeError extends AppError {
  readonly code = ErrorCodes.MEDIA_TOO_LARGE;
  readonly status = 413;
}

export class MediaUploadMismatchError extends AppError {
  readonly code = ErrorCodes.MEDIA_UPLOAD_MISMATCH;
  readonly status = 409;
}

// Reorder payload didn't match the talent's active gallery id set exactly
// (missing/foreign/duplicate/deleted ids). Client recovers by refetching the
// list and reapplying its order.
export class MediaOrderInvalidError extends AppError {
  readonly code = ErrorCodes.MEDIA_ORDER_INVALID;
  readonly status = 409;
}

// Set-as-cover only applies to IMAGE assets — the hero/primaryPhotoUrl
// contract expects a photo.
export class MediaPrimaryInvalidKindError extends AppError {
  readonly code = ErrorCodes.MEDIA_PRIMARY_INVALID_KIND;
  readonly status = 422;
}

// capturedAt is self-declared but a photo cannot have been taken in the
// future — reject instead of silently clamping.
export class MediaCapturedAtInvalidError extends AppError {
  readonly code = ErrorCodes.MEDIA_CAPTURED_AT_INVALID;
  readonly status = 400;
}

export class MediaUploadMissingError extends AppError {
  readonly code = ErrorCodes.MEDIA_UPLOAD_MISSING;
  readonly status = 409;
}

export class MediaAlreadyRegisteredError extends AppError {
  readonly code = ErrorCodes.MEDIA_ALREADY_REGISTERED;
  readonly status = 409;
}

// Set-as-showreel only applies to VIDEO assets — the profile showreel row
// plays a video inline.
export class MediaShowreelInvalidKindError extends AppError {
  readonly code = ErrorCodes.MEDIA_SHOWREEL_INVALID_KIND;
  readonly status = 422;
}

// Talent profile phase (B1): the intro is a video.
export class MediaIntroInvalidKindError extends AppError {
  readonly code = ErrorCodes.MEDIA_INTRO_INVALID_KIND;
  readonly status = 400;
}

// Talent profile phase (B1): only a photo carries a shot type (PATCH
// /media/:id on a VIDEO).
export class MediaShotTypeInvalidKindError extends AppError {
  readonly code = ErrorCodes.MEDIA_SHOT_TYPE_INVALID_KIND;
  readonly status = 400;
}

// Talent profile phase (B1): the slot already holds its limit of photos
// (SHOT_TYPE_LIMITS, or 1 for a one-per-slot type on a relabel). params
// carry { shotType, max }; nothing is replaced.
export class MediaSlotFullError extends AppError {
  readonly code = ErrorCodes.MEDIA_SLOT_FULL;
  readonly status = 409;

  constructor(shotType: string, max: number) {
    super(
      "Photo slot full",
      `You already have ${max} ${shotType} photo${max === 1 ? "" : "s"}.`,
      { shotType, max },
    );
  }
}

// External-credit cap reached (EXTERNAL_CREDITS_MAX). Client shows the
// limit toast; talent deletes an entry to add another.
export class TalentExternalCreditLimitError extends AppError {
  readonly code = ErrorCodes.TALENT_EXTERNAL_CREDIT_LIMIT;
  readonly status = 409;
}

// Block list full (BLOCKED_PRODUCERS_MAX). Every block stays visible and
// undoable in the Blocked accounts list; unblocking one frees a slot.
export class TalentBlockLimitError extends AppError {
  readonly code = ErrorCodes.TALENT_BLOCK_LIMIT;
  readonly status = 409;
}

// Consent write referenced a legal-document version outside the
// KNOWN_LEGAL_VERSIONS whitelist (stale or tampered client). Thrown before
// any write — and before the OTP is consumed on the signup path.
export class ConsentVersionUnknownError extends AppError {
  readonly code = ErrorCodes.CONSENT_VERSION_UNKNOWN;
  readonly status = 400;
}

export class VerificationPendingExistsError extends AppError {
  readonly code = ErrorCodes.VERIFICATION_PENDING_EXISTS;
  readonly status = 409;
}

export class VerificationNotPendingError extends AppError {
  readonly code = ErrorCodes.VERIFICATION_NOT_PENDING;
  readonly status = 409;
}

/** Filing a kind your account type has no standing to file. */
export class VerificationKindNotAllowedError extends AppError {
  readonly code = ErrorCodes.VERIFICATION_KIND_NOT_ALLOWED;
  readonly status = 403;
}

/** A submitted document key does not live under the caller's private prefix. */
export class VerificationDocumentMismatchError extends AppError {
  readonly code = ErrorCodes.VERIFICATION_DOCUMENT_MISMATCH;
  readonly status = 409;
}

/**
 * The reviewer asked for a document that retention already destroyed. 410,
 * not 404: it existed, we deleted it on purpose, and that is the answer.
 */
export class VerificationDocumentGoneError extends AppError {
  readonly code = ErrorCodes.VERIFICATION_DOCUMENT_GONE;
  readonly status = 410;
}

/**
 * Round 4 set 2 — a producer re-filed a required document that is still
 * approved, before the renewal window opened. Filing it again would only
 * queue a review that cannot change anything.
 */
export class VerificationAlreadyApprovedError extends AppError {
  readonly code = ErrorCodes.VERIFICATION_ALREADY_APPROVED;
  readonly status = 409;
}

/**
 * Follow-up #9 — an admin decision Didit's rules refuse. One class, three
 * codes (see ErrorCodes); 409 like the bare ConflictException it replaces.
 */
export type VerificationDiditRefusalCode =
  | typeof ErrorCodes.VERIFICATION_DIDIT_SANDBOX
  | typeof ErrorCodes.VERIFICATION_DIDIT_NOT_PASSED
  | typeof ErrorCodes.VERIFICATION_DIDIT_DECIDES;

export class VerificationDiditRefusalError extends AppError {
  readonly status = 409;

  constructor(
    readonly code: VerificationDiditRefusalCode,
    message: string,
  ) {
    super(message);
  }
}

// --- Trust attestations (ON-SET Phase 6) -------------------------------------

/** Attesting on a booking that was never a paid, completed engagement. */
export class BookingAttestationNotAllowedError extends AppError {
  readonly code = ErrorCodes.BOOKING_ATTESTATION_NOT_ALLOWED;
  readonly status = 409;
}

/** Attestations are write-once — a talent cannot revise the payment record. */
export class BookingAttestationExistsError extends AppError {
  readonly code = ErrorCodes.BOOKING_ATTESTATION_EXISTS;
  readonly status = 409;
}

// =============================================================================
// Project / Role lifecycle errors (Phase 2)
// =============================================================================

/** PATCH attempted on a project in a status that doesn't allow edits. */
export class ProjectNotEditableError extends AppError {
  readonly code = ErrorCodes.PROJECT_NOT_EDITABLE;
  readonly status = 409;
}

/** Submit / approve / reject called on the wrong status. */
export class ProjectInvalidTransitionError extends AppError {
  readonly code = ErrorCodes.PROJECT_INVALID_TRANSITION;
  readonly status = 409;
}

/** Submit attempted on a project with no roles attached. */
export class ProjectRequiresRoleError extends AppError {
  readonly code = ErrorCodes.PROJECT_REQUIRES_ROLE;
  readonly status = 409;
}

/** Non-owner GET on a project that's not yet PUBLISHED. */
export class ProjectNotVisibleError extends AppError {
  readonly code = ErrorCodes.PROJECT_NOT_VISIBLE;
  readonly status = 403;
}

/** Submit attempted by a producer whose verification hasn't been approved. */
export class ProducerNotVerifiedError extends AppError {
  readonly code = ErrorCodes.PRODUCER_NOT_VERIFIED;
  readonly status = 403;
}

/**
 * Round 4 set 2 — a project's FIRST publish while its producer's verification
 * is not APPROVED (never approved, pending, rejected or expired). Thrown by
 * the admin approve only; params.state carries the producer's state.
 */
export class ProducerVerificationRequiredError extends AppError {
  readonly code = ErrorCodes.PRODUCER_VERIFICATION_REQUIRED;
  readonly status = 409;
}

/** Action attempted by a user without a producer profile. */
export class ProducerProfileRequiredError extends AppError {
  readonly code = ErrorCodes.PRODUCER_PROFILE_REQUIRED;
  readonly status = 403;
}

/** PATCH role on a frozen (PUBLISHED) project — only closedAt is allowed. */
export class RoleNotEditableError extends AppError {
  readonly code = ErrorCodes.ROLE_NOT_EDITABLE;
  readonly status = 409;
}

/** DELETE role outside DRAFT — must use close-role instead. */
export class RoleNotDeletableError extends AppError {
  readonly code = ErrorCodes.ROLE_NOT_DELETABLE;
  readonly status = 409;
}

export class ProjectNotDeletableError extends AppError {
  readonly code = ErrorCodes.PROJECT_NOT_DELETABLE;
  readonly status = 409;
}

export class ProjectCityInvalidError extends AppError {
  readonly code = ErrorCodes.PROJECT_CITY_INVALID;
  readonly status = 400;
}

export class RoleAgeBelowAdultError extends AppError {
  readonly code = ErrorCodes.ROLE_AGE_BELOW_ADULT;
  readonly status = 400;
}

export class ProjectDateInPastError extends AppError {
  readonly code = ErrorCodes.PROJECT_DATE_IN_PAST;
  readonly status = 400;
}

/** Close-role on an already-closed role. */
export class RoleAlreadyClosedError extends AppError {
  readonly code = ErrorCodes.ROLE_ALREADY_CLOSED;
  readonly status = 409;
}

/** Close-role on a project that isn't live (DRAFT roles are deleted instead). */
export class RoleNotClosableError extends AppError {
  readonly code = ErrorCodes.ROLE_NOT_CLOSABLE;
  readonly status = 409;
}

/**
 * Reopen-role where the role could not take applications anyway.
 * `params.reason`: PROJECT_NOT_PUBLISHED | SHOOT_ENDED | DEADLINE_PASSED
 * (extend the deadline with reopen-applications instead) | CHANGED (raced).
 */
export class RoleNotReopenableError extends AppError {
  readonly code = ErrorCodes.ROLE_NOT_REOPENABLE;
  readonly status = 409;
}

/**
 * ON-SET Phase 8 — submit attempted on a project with no shoot start date.
 *
 * Checked at submit and nowhere else, for the same reason as the deadline
 * above: a producer scaffolds a project before they know the schedule, and
 * fighting them on every intermediate save would push them to invent a date.
 * At submit the dates stop being planning and become a promise to talent:
 * the shoot reminders and the hub's next shoot are only as good as this field.
 */
export class ProjectShootDatesRequiredError extends AppError {
  readonly code = ErrorCodes.PROJECT_SHOOT_DATES_REQUIRED;
  readonly status = 409;
}

/**
 * Production round 2 (decision 6) — submit attempted on a project with no
 * city or no governorate.
 *
 * Same shape as the shoot-date rule above: the wizard asks for the location
 * on its second step, so a draft must be able to exist without one. Submit is
 * the gate because everything past it is talent-facing — discovery filters,
 * match scoring and saved-search alerts key off the governorate, and every
 * public read prints the city. Those views are typed non-null on the strength
 * of this check.
 */
export class ProjectLocationRequiredError extends AppError {
  readonly code = ErrorCodes.PROJECT_LOCATION_REQUIRED;
  readonly status = 409;
}

/**
 * Production round 4 (G) — the apply deadline, on the shoot-date rule above
 * (and its status): a draft opens without one, submit refuses a project
 * missing it, and a live project cannot clear it. Live projects published
 * before round 4 without one keep running (decision 5); they are only asked
 * for one when an edit touches the deadline.
 *
 * Replaces PROJECT_DEADLINE_PASSED, which compared instants: the deadline is
 * a Cairo calendar day now (see project/apply-deadline.rules.ts).
 */
export class ProjectApplyDeadlineRequiredError extends AppError {
  readonly code = ErrorCodes.PROJECT_APPLY_DEADLINE_REQUIRED;
  readonly status = 409;
}

/** Round 4 (G) — the deadline's Cairo day is before today. Today is allowed. */
export class ProjectApplyDeadlinePastError extends AppError {
  readonly code = ErrorCodes.PROJECT_APPLY_DEADLINE_PAST;
  readonly status = 409;
}

/**
 * Round 4 (G) — the deadline's Cairo day is after the shoot-start day. The
 * shoot-start day itself is allowed. Only checked when a shoot start exists.
 */
export class ProjectApplyDeadlineAfterShootError extends AppError {
  readonly code = ErrorCodes.PROJECT_APPLY_DEADLINE_AFTER_SHOOT;
  readonly status = 409;
}

/**
 * Owner rule 2026-12-17 — add-role on a project whose apply deadline has
 * passed (the Cairo-day rule in shared/scheduling/apply-deadline.ts). Drafts
 * and live projects alike; a project with no deadline has no limit.
 * params.applyDeadline carries the stored deadline (ISO). Thrown after the
 * editable check, so a project that takes no roles at all still answers
 * PROJECT_NOT_EDITABLE.
 */
export class ProjectRoleDeadlinePassedError extends AppError {
  readonly code = ErrorCodes.PROJECT_ROLE_DEADLINE_PASSED;
  readonly status = 409;
}

/**
 * ON-SET Phase 7 — reopen called on a project with no auto-closed roles.
 * Silently succeeding would tell the producer their casting call is live
 * again when nothing changed.
 */
export class ProjectNothingToReopenError extends AppError {
  readonly code = ErrorCodes.PROJECT_NOTHING_TO_REOPEN;
  readonly status = 409;
}

/**
 * ON-SET Phase 9 — close called on a project that still has ISSUED or
 * ACCEPTED bookings.
 *
 * This is a refusal, not a cascade, and that is the whole design. An ACCEPTED
 * booking is a day a talent has cleared and turned other work down for;
 * "close" is a producer tidying their dashboard, and no amount of dashboard
 * tidying should cancel someone's job as a side effect. The producer cancels
 * or completes each booking deliberately, which routes through the booking
 * state machine and notifies the talent — exactly the path they would take
 * if they had thought about it.
 *
 * `params` carries `{ liveBookingCount, blockers[] }` so the client can name
 * the work rather than saying "something is in the way".
 */
export class ProjectHasLiveBookingsError extends AppError {
  readonly code = ErrorCodes.PROJECT_HAS_LIVE_BOOKINGS;
  readonly status = 409;
}

/**
 * A cover key that does not sit under `project/{projectId}/cover/`.
 *
 * The presign endpoint mints the key and the client hands the same key back;
 * anything else means the client is naming an object it was not given. 400,
 * not 403 — this is a malformed request, and saying "forbidden" would
 * confirm that some other project's key exists.
 */
export class ProjectCoverKeyInvalidError extends AppError {
  readonly code = ErrorCodes.PROJECT_COVER_KEY_INVALID;
  readonly status = 400;
}

/** A logo key that does not sit under `producer/{producerId}/logo/`. */
export class ProducerLogoKeyInvalidError extends AppError {
  readonly code = ErrorCodes.PRODUCER_LOGO_KEY_INVALID;
  readonly status = 400;
}

/**
 * Round 4 set 3: an accountTypeKey that is unknown, archived or outside the
 * account's group (params.accountTypeKey, params.accountGroup).
 */
export class ProducerAccountTypeInvalidError extends AppError {
  readonly code = ErrorCodes.PRODUCER_ACCOUNT_TYPE_INVALID;
  readonly status = 400;
}

/**
 * Round 4 set 3: a label a live type uses, or a new type's key an archived
 * type holds (params.existingTypeId).
 */
export class ProducerAccountTypeDuplicateError extends AppError {
  readonly code = ErrorCodes.PRODUCER_ACCOUNT_TYPE_DUPLICATE;
  readonly status = 409;
}

/** Round 4 set 3: a reorder list that is not exactly the group's types. */
export class ProducerAccountTypeStaleOrderError extends AppError {
  readonly code = ErrorCodes.PRODUCER_ACCOUNT_TYPE_STALE_ORDER;
  readonly status = 409;
}

// =============================================================================
// Application errors (Sprint 4)
// =============================================================================

/** Talent already applied to this role — unique key (roleId, talentId). */
export class ApplicationExistsError extends AppError {
  readonly code = ErrorCodes.APPLICATION_EXISTS;
  readonly status = 409;
}

/**
 * Apply attempted on a role that's not currently accepting applications.
 * Reasons: parent project not PUBLISHED, role closedAt set, talent missing
 * profile, talent profile HIDDEN. The 403 status keeps the rule recoverable
 * (talent can fix on their side: publish profile, find another open role).
 */
export class ApplicationNotAllowedError extends AppError {
  readonly code = ErrorCodes.APPLICATION_NOT_ALLOWED;
  readonly status = 403;
}

// =============================================================================
// Booking errors (Sprint 5)
// =============================================================================

/**
 * QA 2026-11-02 (P3): the application is in the wrong state for this verb
 * (already shortlisted, already withdrawn, ...). 409 so a client can tell
 * "someone got there first" from "you may not".
 */
export class ApplicationInvalidTransitionError extends AppError {
  readonly code = ErrorCodes.APPLICATION_INVALID_TRANSITION;
  readonly status = 409;
}

/**
 * The role is not taking work: project not PUBLISHED, role closed, apply
 * deadline or shoot over, or the producer's account is deleted/suspended.
 * One code for all of them on purpose — the talent's next step is the same
 * and the producer's account state is not theirs to learn.
 */
export class RoleNotOpenError extends AppError {
  readonly code = ErrorCodes.ROLE_NOT_OPEN;
  readonly status = 409;
}

/** The offer's application left the shortlist; it can no longer be booked. */
export class BookingApplicationNotBookableError extends AppError {
  readonly code = ErrorCodes.BOOKING_APPLICATION_NOT_BOOKABLE;
  readonly status = 409;
}

/** Accepting would exceed the role's headcount. */
export class BookingRoleFullError extends AppError {
  readonly code = ErrorCodes.BOOKING_ROLE_FULL;
  readonly status = 409;
}

/**
 * Generic "you can't book this right now" — surface for prerequisites that
 * the actor can resolve: source application not SHORTLISTED, role closed,
 * project not PUBLISHED, etc. 403 keeps it recoverable.
 */
export class BookingNotAllowedError extends AppError {
  readonly code = ErrorCodes.BOOKING_NOT_ALLOWED;
  readonly status = 403;
}

/**
 * State-machine violation: caller tried to transition a Booking from a
 * state that does not allow the requested verb (e.g. accept on a CANCELLED
 * booking, complete on a DECLINED booking). Mirrors
 * ProjectInvalidTransitionError. 409 because the resource exists but the
 * verb is wrong for its current state.
 */
export class BookingInvalidTransitionError extends AppError {
  readonly code = ErrorCodes.BOOKING_INVALID_TRANSITION;
  readonly status = 409;
}

/**
 * Round 4 simplification 02: the application's talent has blocked the
 * producer, so the producer can no longer change it (shortlist, un-shortlist,
 * reject, add a note) until an unblock. 403 with a neutral title and detail:
 * it never names the cause. Reads still work.
 */
export class ApplicationClosedError extends AppError {
  readonly code = ErrorCodes.APPLICATION_CLOSED;
  readonly status = 403;

  constructor() {
    super(
      "This application is closed",
      "No changes can be made to this application.",
    );
  }
}

/**
 * Round 4 simplification 02: the booking's talent has blocked its producer,
 * so no action on it (or a new offer between them) is possible until an
 * unblock. 403, the same code, title and detail for both sides; it never
 * names the cause, so the producer cannot tell it from any other closure.
 */
export class BookingClosedError extends AppError {
  readonly code = ErrorCodes.BOOKING_CLOSED;
  readonly status = 403;

  constructor() {
    super("This booking is closed", "No changes can be made to this booking.");
  }
}

/**
 * Producer attempted to issue a second booking for a (role, talent) pair
 * while an existing booking is still ACTIVE (ISSUED or ACCEPTED). They
 * must cancel the existing one first. 409 because the conflict is on
 * resource state, not on the input.
 */
export class BookingActiveConflictError extends AppError {
  readonly code = ErrorCodes.BOOKING_ACTIVE_CONFLICT;
  readonly status = 409;
}

// =============================================================================
// Messaging errors (Sprint 6)
// =============================================================================

/**
 * Caller tried to append a USER message to a closed thread. Threads
 * close on application terminal state (REJECTED / WITHDRAWN) or
 * 30 days post-COMPLETED. 409 because the thread exists but the verb
 * is wrong for its current state.
 */
export class ThreadClosedError extends AppError {
  readonly code = ErrorCodes.THREAD_CLOSED;
  readonly status = 409;
}

/**
 * Reserved for a future moderation policy that blocks instead of
 * sanitizes. Not raised in Sprint 6 — sanitize-and-flag is the
 * default. 422 because the body itself is the problem.
 */
export class MessageBlockedError extends AppError {
  readonly code = ErrorCodes.MESSAGE_BLOCKED;
  readonly status = 422;
}

/**
 * The message was nothing but contact details: after redaction no content
 * is left. 422 because the body is the problem, not the thread's state —
 * the old 409 THREAD_CLOSED told the client the thread had closed.
 */
export class MessageOnlyContactError extends AppError {
  readonly code = ErrorCodes.MESSAGE_ONLY_CONTACT;
  readonly status = 422;
}

/**
 * One party has blocked the other. Neither side can message, and no new
 * thread is opened between them.
 */
export class ThreadBlockedError extends AppError {
  readonly code = ErrorCodes.THREAD_BLOCKED;
  readonly status = 403;
}

/**
 * UX phase B2: the message a send replies to cannot be replied to.
 * `params.reason` is a ReplyTargetRefusalReason: NOT_IN_THREAD for an
 * unknown id and for another thread's message alike, SYSTEM_MESSAGE for a
 * narration line.
 */
export class ReplyTargetInvalidError extends AppError {
  readonly code = ErrorCodes.REPLY_TARGET_INVALID;
  readonly status = 400;

  constructor(reason: ReplyTargetRefusalReason) {
    super(
      "Cannot reply to this message",
      reason === "SYSTEM_MESSAGE"
        ? "Only chat messages can be replied to."
        : "The message replied to is not in this thread.",
      { reason },
    );
  }
}

/** Update 5: no such message in this thread (404, like an unknown id). */
export class MessageNotFoundError extends AppError {
  readonly code = ErrorCodes.MESSAGE_NOT_FOUND;
  readonly status = 404;

  constructor() {
    super("Message not found", "This message is no longer available.");
  }
}

/** Update 5: only the sender can edit or delete a message (403). */
export class MessageNotYoursError extends AppError {
  readonly code = ErrorCodes.MESSAGE_NOT_YOURS;
  readonly status = 403;

  constructor() {
    super("Not your message", "You can only edit or delete messages you sent.");
  }
}

/**
 * Update 5: the edit window has closed (409). `editableUntil` is when it
 * closed; MODERATED is a message a moderator hid, which is never editable.
 */
export class MessageEditWindowClosedError extends AppError {
  readonly code = ErrorCodes.MESSAGE_EDIT_WINDOW_CLOSED;
  readonly status = 409;

  constructor(editableUntil: Date, reason: "EXPIRED" | "MODERATED") {
    super("Edit window closed", "This message can no longer be edited.", {
      editableUntil: editableUntil.toISOString(),
      reason,
    });
  }
}

/** Update 5: a deleted message cannot be edited (409). */
export class MessageDeletedError extends AppError {
  readonly code = ErrorCodes.MESSAGE_DELETED;
  readonly status = 409;

  constructor() {
    super("Message deleted", "This message was deleted.");
  }
}

// =============================================================================
// Review errors (Sprint 8)
// =============================================================================

/**
 * Review submission attempted on a booking that hasn't reached
 * COMPLETED yet, or where the actor isn't a participant. 403 because
 * it's a recoverable check the actor can resolve (waiting for the
 * shoot to complete, or the actor isn't who they think they are).
 */
export class ReviewNotEligibleError extends AppError {
  readonly code = ErrorCodes.REVIEW_NOT_ELIGIBLE;
  readonly status = 403;
}

/**
 * Actor's side has already reviewed this booking. 409 because the
 * resource exists; the second submission is the conflict.
 */
export class ReviewAlreadyExistsError extends AppError {
  readonly code = ErrorCodes.REVIEW_ALREADY_EXISTS;
  readonly status = 409;
}

// =============================================================================
// Invitation errors (Sprint 10)
// =============================================================================

/**
 * Invite refused for this (role, talent) pair. `params.reason` says why:
 * ROLE_NOT_OPEN | ALREADY_APPLIED | ALREADY_INVITED (one invitation ever per
 * pair). Round 4 folded the old 409 INVITATION_EXISTS into ALREADY_INVITED.
 */
export class InvitationNotAllowedError extends AppError {
  readonly code = ErrorCodes.INVITATION_NOT_ALLOWED;
  readonly status = 403;
}

/** Decline attempted on an invitation that already left PENDING. */
export class InvitationNotPendingError extends AppError {
  readonly code = ErrorCodes.INVITATION_NOT_PENDING;
  readonly status = 409;
}

// =============================================================================
// Skills taxonomy errors (production round 3)
// =============================================================================

/**
 * A new or renamed skill/group clashes with an existing one
 * (params.existingSkillId / params.existingGroupId).
 */
export class SkillTaxonomyDuplicateError extends AppError {
  readonly code = ErrorCodes.SKILL_TAXONOMY_DUPLICATE;
  readonly status = 409;
}

/**
 * Hard delete of a skill still stored on talents or roles
 * (params.talents, params.roles, params.leveledPicks) — archive it instead.
 */
export class SkillInUseError extends AppError {
  readonly code = ErrorCodes.SKILL_IN_USE;
  readonly status = 409;
}

/** Delete of a section that holds skills, or a group that holds any. */
export class SkillTaxonomyNotEmptyError extends AppError {
  readonly code = ErrorCodes.SKILL_TAXONOMY_NOT_EMPTY;
  readonly status = 409;
}

/** A reorder list that is not exactly the current children. */
export class SkillTaxonomyStaleOrderError extends AppError {
  readonly code = ErrorCodes.SKILL_TAXONOMY_STALE_ORDER;
  readonly status = 409;
}

// --- Talent referral program (docs/referral/CONTRACT.md) ---------------------

/** The switch is on and the talent sent no code (or has no redemption). */
export class ReferralCodeRequiredError extends AppError {
  readonly code = ErrorCodes.REFERRAL_CODE_REQUIRED;
  readonly status = 400;
}

/**
 * The code cannot be used. `params` carries `{ reason, pausedMessage? }`;
 * the envelope repeats it as `details`, the name the contract uses.
 */
export class ReferralCodeInvalidError extends AppError {
  readonly code = ErrorCodes.REFERRAL_CODE_INVALID;
  readonly status = 400;
  readonly details: Record<string, unknown>;

  constructor(title: string, detail: string, details: Record<string, unknown>) {
    super(title, detail, details);
    this.details = details;
  }
}

/** A disposable email domain, refused for talents while the switch is on. */
export class EmailNotAllowedError extends AppError {
  readonly code = ErrorCodes.EMAIL_NOT_ALLOWED;
  readonly status = 400;
}

/** Admin: a campaign code that already exists (after normalisation). */
export class ReferralCodeTakenError extends AppError {
  readonly code = ErrorCodes.REFERRAL_CODE_TAKEN;
  readonly status = 409;
}

/**
 * Admin PATCH: REVOKED is final (no status change out of it), and a code
 * is revoked only through POST …/revoke (never `status: REVOKED`).
 */
export class ReferralCodeRevokedError extends AppError {
  readonly code = ErrorCodes.REFERRAL_CODE_REVOKED;
  readonly status = 409;
}

// --- Round 4: password and Apple/Google sign-in (docs/round-4/AUTH-CONTRACT.md)

/** Password sign-up, or a new Apple/Google account, on an email in use. */
export class EmailInUseError extends AppError {
  readonly code = ErrorCodes.EMAIL_IN_USE;
  readonly status = 409;
}

/** The new password breaks the policy; params { reason, minLength, maxLength }. */
export class WeakPasswordError extends AppError {
  readonly code = ErrorCodes.WEAK_PASSWORD;
  readonly status = 400;
}

/**
 * Password login: one answer for an unknown email, a wrong password and an
 * account that has no password.
 */
export class InvalidCredentialsError extends AppError {
  readonly code = ErrorCodes.INVALID_CREDENTIALS;
  readonly status = 401;
}

/** Apple/Google sign-in (intent "signin") that matches no account. */
export class AccountNotFoundError extends AppError {
  readonly code = ErrorCodes.ACCOUNT_NOT_FOUND;
  readonly status = 404;
}

export class ResetTokenInvalidError extends AppError {
  readonly code = ErrorCodes.RESET_TOKEN_INVALID;
  readonly status = 400;
}

export class ResetTokenExpiredError extends AppError {
  readonly code = ErrorCodes.RESET_TOKEN_EXPIRED;
  readonly status = 400;
}

// --- UX phase B1: sign-in (docs/ux-phase/B1-sign-in.md)

/** Password reset with a code: every way the code or address can fail. */
export class ResetCodeInvalidError extends AppError {
  readonly code = ErrorCodes.RESET_CODE_INVALID;
  readonly status = 400;
}

/** A verification code asked for an address that counts as verified. */
export class EmailAlreadyVerifiedError extends AppError {
  readonly code = ErrorCodes.EMAIL_ALREADY_VERIFIED;
  readonly status = 409;
}

/** An account with no type yet on a route that needs one. */
export class AccountTypeRequiredError extends AppError {
  readonly code = ErrorCodes.ACCOUNT_TYPE_REQUIRED;
  readonly status = 403;
}

/** The account already has a different type; params.type. */
export class AccountTypeAlreadySetError extends AppError {
  readonly code = ErrorCodes.ACCOUNT_TYPE_ALREADY_SET;
  readonly status = 409;
}

/** The chosen type is not open yet; params.type. */
export class AccountTypeUnavailableError extends AppError {
  readonly code = ErrorCodes.ACCOUNT_TYPE_UNAVAILABLE;
  readonly status = 403;
}

/** The Apple/Google token failed verification; params.reason. */
export class SocialTokenInvalidError extends AppError {
  readonly code = ErrorCodes.SOCIAL_TOKEN_INVALID;
  readonly status = 401;
}

/** Apple/Google sign-in is not configured on this server. */
export class AuthProviderNotConfiguredError extends AppError {
  readonly code = ErrorCodes.AUTH_PROVIDER_NOT_CONFIGURED;
  readonly status = 503;
}

/** The provider's signing keys could not be fetched. */
export class AuthProviderUnavailableError extends AppError {
  readonly code = ErrorCodes.AUTH_PROVIDER_UNAVAILABLE;
  readonly status = 503;
}

/**
 * Apple/Google sign-in without a linked identity, whose token has no email
 * the provider vouches for: nothing is linked or created.
 */
export class SocialEmailUnverifiedError extends AppError {
  readonly code = ErrorCodes.SOCIAL_EMAIL_UNVERIFIED;
  readonly status = 409;
}

/** Too many password checks are queued on this instance; retry shortly. */
export class AuthBusyError extends AppError {
  readonly code = ErrorCodes.AUTH_BUSY;
  readonly status = 503;
}

// =============================================================================
// UX phase B7: guardian-managed minors (docs/ux-phase/B7-guardian-minors.md)
// =============================================================================

/** Guardian setup by an account that is not a guardian account. */
export class GuardianAccountRequiredError extends AppError {
  readonly code = ErrorCodes.GUARDIAN_ACCOUNT_REQUIRED;
  readonly status = 403;
}

/** POST /v1/talents/me by a guardian account: guardian setup makes its profile. */
export class GuardianSetupRequiredError extends AppError {
  readonly code = ErrorCodes.GUARDIAN_SETUP_REQUIRED;
  readonly status = 409;
}

/** A role for guardian-managed minors outside its age rule; params.field. */
export class RoleKidAgeRangeError extends AppError {
  readonly code = ErrorCodes.ROLE_KID_AGE_RANGE;
  readonly status = 400;
}
