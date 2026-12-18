// =============================================================================
// Domain events.
// -----------------------------------------------------------------------------
// All event names are namespaced (`<aggregate>.<event>`) so the in-process
// EventEmitter can route by wildcard if needed. Adding a new event:
//   1. add the constant here
//   2. define a payload interface in this file
//   3. emit via EventEmitter2 with the constant, never a raw string
//   4. wire any subscribers (see modules/notification/notification.listener)
// =============================================================================

export const Events = {
  UserCreated: "user.created",
  UserDeleted: "user.deleted",
  ProfileUpdated: "profile.updated",
  ProjectSubmitted: "project.submitted",
  ProjectApproved: "project.approved",
  ProjectRejected: "project.rejected",
  // Decision G (2026-09-15): a PUBLISHED project's shoot dates moved.
  ProjectDatesChanged: "project.dates_changed",
  ApplicationSubmitted: "application.submitted",
  ApplicationShortlisted: "application.shortlisted",
  ApplicationRejected: "application.rejected",
  ApplicationWithdrawn: "application.withdrawn",
  ApplicationStatusChanged: "application.status_changed",
  BookingIssued: "booking.issued",
  BookingAccepted: "booking.accepted",
  BookingDeclined: "booking.declined",
  BookingCancelled: "booking.cancelled",
  BookingCompleted: "booking.completed",
  // Sprint 6: messaging — fired when a USER message lands. The notification
  // listener wakes the recipient's bell badge; the messaging UI itself
  // does not depend on this (it polls the thread directly while open).
  MessageCreated: "message.created",
  MessageFlagged: "message.flagged",
  // Verification review decisions. `VerificationApproved` was declared back
  // in Sprint 6 and never emitted or listened to; ON-SET Phase 6 is what
  // finally wired it up and added its rejection counterpart. Both carry
  // VerificationDecidedPayload, so the listener branches on event name.
  VerificationApproved: "verification.approved",
  VerificationRejected: "verification.rejected",
  // Round 4 set 2: the producer verification expiry cron. One EXPIRING per
  // reminder step per approval cycle (dedup: stamp columns on
  // ProducerProfile), one EXPIRED per cycle (dedup: the verified flip).
  ProducerVerificationExpiring: "producer_verification.expiring",
  ProducerVerificationExpired: "producer_verification.expired",
  // Talent referral program: an invitee's ID verification was approved and
  // the inviter's personal code got a seat back. Emitted after the approval
  // commits, once per invitee (qualifiedAt is the dedup).
  ReferralSeatEarned: "referral.seat_earned",
  // ON-SET Phase 7: a role the talent saved to drafts enters the final 24
  // hours before its apply deadline. Emitted by the saved-role sweep, one
  // per save, at most once per save (deadlineNotifiedAt is the dedup).
  SavedRoleDeadline: "saved_role.deadline",
  // ON-SET Phase 8: the scheduled family. All three are emitted by a cron
  // sweep, one per booking, at most once per booking — the dedup lives in a
  // dedicated stamp column on Booking, not in the event bus.
  ShootReminder: "shoot.reminder",
  ShootToday: "shoot.today",
  RatingReminder: "rating.reminder",
  // Sprint 10: ratings — fired after a rating row + cached aggregates
  // commit. The notification listener notifies the ratee.
  RatingCreated: "rating.created",
  // Sprint 10: invite-to-apply — producer invited a talent to a role.
  InvitationCreated: "invitation.created",
  // Sprint 10: per-recipient role-match alert fanned out on project approval.
  RoleMatched: "role.matched",
  // Q2.8 (QA P-26): a role's skill lists changed after applications existed;
  // the application module re-scores the stored hit counts.
  RoleSkillsUpdated: "role.skills_updated",
  // Sprint 11: self-tape request lifecycle. Every transition emits the
  // same TapeRequestEventPayload shape so the notification listener can
  // branch on event name only (same convention as bookings).
  TapeRequestCreated: "tape_request.created",
  TapeRequestSubmitted: "tape_request.submitted",
  TapeRequestDeclined: "tape_request.declined",
  TapeRequestCancelled: "tape_request.cancelled",
  // QA 2026-11-02: a talent blocked a producer. Since round 4 set 3 the
  // block's own transaction closes every thread between the two; the
  // messaging listener drops both sides' thread counts and badges and closes
  // any thread opened since. Emitted by TalentBlockService.block.
  TalentBlockedProducer: "talent.blocked_producer",
  // Round 4 set 3: a block withdrew or declined something on the producer's
  // projects. The notification listener writes one neutral
  // TALENT_UNAVAILABLE row per project, and (simplification 02) one neutral
  // PRODUCER_BOOKING_CANCELLED row per booking the block cancelled. Emitted
  // by TalentBlockService.block, after commit, only when something changed.
  TalentUnavailable: "talent.unavailable",
  // Control Room (2026-11-10): an AuditLog row was written. Emitted by
  // AuditService after a successful write; the admin metrics cache listens
  // so a queue count drops the moment an operator decides.
  AuditLogged: "audit.logged",
} as const;

export type EventName = (typeof Events)[keyof typeof Events];

export interface AuditLoggedPayload {
  action: string;
  subjectType: string;
  subjectId: string;
}

/**
 * Declared in Sprint 1 and never emitted until ON-SET Phase 9, which needed
 * a way for the talent module to tell the application module that a profile
 * changed without either importing the other.
 */
export interface ProfileUpdatedPayload {
  talentId?: string;
  producerId?: string;
  userId: string;
  /**
   * The talent's skills AFTER the write, present only when they changed.
   * Carried on the event rather than re-read by the listener so the
   * listener cannot race a later edit and write back a stale ranking.
   */
  skills?: readonly string[];
}

export interface ApplicationSubmittedPayload {
  applicationId: string;
  roleId: string;
  talentId: string;
  producerId: string;
}

// Sprint 5: emitted whenever ApplicationService transitions an application
// past SUBMITTED. The notification listener consumes this to write a row
// into the talent's notification feed (or producer's, for withdrawn).
//
// Sprint 6: extended with talentUserId + producerUserId so the messaging
// listener can auto-create a Thread on `application.shortlisted` without
// re-querying the user join. recipientUserId stays for the notification
// listener that doesn't care which side is which.
export interface ApplicationStatusChangedPayload {
  applicationId: string;
  roleId: string;
  talentId: string;
  producerId: string;
  // User-id pair for both participants — needed by the messaging listener
  // for thread creation. The notification listener still uses
  // recipientUserId for its single-target write.
  talentUserId: string;
  producerUserId: string;
  // Recipient resolution: who should be notified. The producer is notified
  // when the talent withdraws; the talent is notified for shortlist/reject.
  // The listener could derive this from the event name, but passing it
  // explicitly keeps the listener pure and testable.
  recipientUserId: string;
  // Snapshot of useful context for the notification body — saves a join
  // when rendering the title/body string.
  roleTitle: string;
  projectTitle: string;
  producerCompanyName: string;
  talentDisplayName: string;
}

// Sprint 5: shared booking event payload. Every booking transition emits
// the same shape so the listener can branch on event name only.
export interface BookingEventPayload {
  bookingId: string;
  applicationId: string;
  roleId: string;
  talentId: string;
  producerId: string;
  recipientUserId: string;
  // Context for notification body
  roleTitle: string;
  projectTitle: string;
  producerCompanyName: string;
  talentDisplayName: string;
  // Optional human-readable reason — used in body text for declined / cancelled
  reason?: string;
}

// Sprint 6: emitted whenever a USER message lands. The notification listener
// fans out a "new message" bell row to the recipient. SYSTEM messages do
// not emit this — they're already triggered by the upstream booking event
// and don't deserve a duplicate notification.
export interface MessageCreatedPayload {
  messageId: string;
  threadId: string;
  applicationId: string;
  // Sender + recipient — both required for USER messages. The recipient
  // is the OTHER side of the thread (talent if producer sent, vice
  // versa). The notification listener uses recipientUserId.
  fromId: string;
  recipientUserId: string;
  // Excerpt for notification body (first 60 chars, ellipsized).
  bodyPreview: string;
  flagged: boolean;
  // Context for notification rendering
  senderDisplayName: string;
  roleTitle: string;
  projectTitle: string;
}

// Sprint 10: emitted after a rating is persisted and the subject's cached
// aggregates are updated. recipientUserId is the RATEE; raterDisplayName
// renders into the REVIEW_RECEIVED template's {talent} token (generic
// "sender" semantics, same convention as MessageCreatedPayload).
export interface RatingCreatedPayload {
  ratingId: string;
  bookingId: string;
  applicationId: string;
  recipientUserId: string;
  raterDisplayName: string;
  roleTitle: string;
  projectTitle: string;
}

// Sprint 10: emitted after an invitation row commits. The notification
// listener writes an INVITE_RECEIVED row + push for the invited talent.
export interface InvitationCreatedPayload {
  invitationId: string;
  roleId: string;
  talentId: string;
  recipientUserId: string;
  producerCompanyName: string;
  roleTitle: string;
  projectTitle: string;
}

// QA 2026-11-02: emitted after a talent adds a producer to their block list.
export interface TalentBlockedProducerPayload {
  talentId: string;
  producerId: string;
  /** Threads the block's own transaction closed (round 4 set 3). */
  closedThreads: number;
}

// Round 4 set 3: one event per block, one notification per project in it.
// Never carries the block or its reason: the producer must not learn either.
export interface TalentUnavailablePayload {
  /** The producer's user. */
  recipientUserId: string;
  producerId: string;
  talentId: string;
  talentDisplayName: string;
  /** TALENT_UNAVAILABLE, one per project. */
  projects: ReadonlyArray<{ projectId: string; projectTitle: string }>;
  /**
   * Simplification 02: PRODUCER_BOOKING_CANCELLED, one per booking the block
   * cancelled. A project listed here is left out of `projects`: the booking
   * notice already tells the producer the talent is out of it.
   */
  cancelledBookings: ReadonlyArray<{
    bookingId: string;
    applicationId: string;
    roleTitle: string;
    projectId: string;
    projectTitle: string;
  }>;
}

// Sprint 10: emitted by ProjectService.approve after the publish commit.
export interface ProjectApprovedPayload {
  projectId: string;
  producerId: string;
}

// Sprint 10: one event per matched talent, emitted by the discovery
// role-match listener. The notification listener renders ROLE_MATCHED.
export interface RoleMatchedPayload {
  recipientUserId: string;
  projectId: string;
  projectTitle: string;
  roleId: string;
  roleTitle: string;
  producerCompanyName: string;
}

// Sprint 11: shared self-tape request event payload. Every tape-request
// transition emits the same shape (see BookingEventPayload for the same
// pattern). recipientUserId is the OTHER side of the transition:
//   created   → talent      submitted → producer
//   declined  → producer    cancelled → talent
export interface TapeRequestEventPayload {
  tapeRequestId: string;
  applicationId: string;
  roleId: string;
  talentId: string;
  producerId: string;
  recipientUserId: string;
  // Context for notification body
  roleTitle: string;
  projectTitle: string;
  producerCompanyName: string;
  talentDisplayName: string;
  // Optional human-readable decline reason (already sanitized).
  reason?: string;
}

/**
 * ON-SET Phase 6 — a reviewer approved or rejected a verification.
 *
 * Deliberately carries no document reference of any kind. A notification row
 * is long-lived, readable by push infrastructure, and rendered on a lock
 * screen; nothing about the identity document belongs in it.
 */
/**
 * ON-SET Phase 7 — a saved casting call is about to close.
 *
 * Carries the rendering tokens rather than ids alone so the listener does
 * not re-query rows the sweep already had in hand.
 */
export interface SavedRoleDeadlinePayload {
  savedRoleId: string;
  roleId: string;
  recipientUserId: string;
  roleTitle: string;
  projectTitle: string;
}

/**
 * ON-SET Phase 8 — a confirmed shoot is approaching, or is today.
 *
 * One payload for both events: they differ in timing and template, not in
 * what they know. Carries the rendering tokens rather than ids alone so the
 * listener never re-queries rows the sweep already had in hand.
 *
 * `addressLine` is populated ONLY on the shoot-day event, and only from a
 * booking that is ACCEPTED — the same audience the address reveal permits
 * everywhere else. Null means the producer never filled one in, and the
 * template degrades to naming the city.
 */
export interface ShootEventPayload {
  bookingId: string;
  roleId: string;
  recipientUserId: string;
  roleTitle: string;
  projectTitle: string;
  producerCompanyName: string;
  city: string;
  addressLine: string | null;
  /** Lead time in days. Rendered into the copy so the two cannot drift. */
  leadDays: number;
}

/**
 * ON-SET Phase 8 — a completed booking the talent has not reviewed yet.
 *
 * Deliberately talent-side only. A producer-side nudge would double the
 * volume of the least urgent notification in the system for the party who
 * already has a dashboard telling them the same thing.
 */
export interface RatingReminderPayload {
  bookingId: string;
  recipientUserId: string;
  roleTitle: string;
  projectTitle: string;
  producerCompanyName: string;
}

export interface VerificationDecidedPayload {
  verificationId: string;
  recipientUserId: string;
  kind: string;
  /** Reviewer's rejection reason on the rejected event. */
  reason?: string;
  /**
   * Who filed it (round 4 set 2). Routes the notification: an individual
   * producer's NATIONAL_ID belongs on /verify-producer, not on the talent
   * identity screen. Absent → routed by kind, as before.
   */
  filedAs?: "TALENT" | "PRODUCER";
  /**
   * Approved event, producers only: the document was approved but the
   * business verification still waits on other required documents.
   */
  incomplete?: boolean;
  /**
   * With `incomplete`: the producer is verified, and the document is toward
   * renewing that verification (the notice says "renewal", not "shows as
   * verified once…").
   */
  renewal?: boolean;
}

export interface ProducerVerificationExpiryPayload {
  producerId: string;
  recipientUserId: string;
  /** ISO end of the approval. */
  expiresAt: string;
  /** Whole days left, rounded up (EXPIRING only; 0 on EXPIRED). */
  daysLeft: number;
}

export interface ReferralSeatEarnedPayload {
  /** The inviter (owner of the personal code). */
  recipientUserId: string;
  /** The inviter's talent profile, the notification's subject. */
  talentProfileId: string | null;
  codeId: string;
  /** Free seats on the code after the one just earned. */
  seatsLeft: number;
}

export interface RoleSkillsUpdatedPayload {
  roleId: string;
  requiredSkills: readonly string[];
  preferredSkills: readonly string[];
}

export interface ProjectDatesChangedPayload {
  projectId: string;
  projectTitle: string;
  producerCompanyName: string;
  shootStart: string | null;
  shootEnd: string | null;
  /** Every live applicant, with the application the notification links to. */
  recipients: ReadonlyArray<{ userId: string; applicationId: string }>;
}
