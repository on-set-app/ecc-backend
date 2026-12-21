import {
  NotificationPriorities,
  type NotificationPriority,
  type NotificationType,
} from "@shared";

// =============================================================================
// Notification priority classifier — ON-SET Phase 8.
// -----------------------------------------------------------------------------
// One question per notification type: does this need to reach a phone right
// now, eventually, or only when the user goes looking?
//
//   INSTANT   an outcome the user is waiting on. Sound, high-importance
//             channel. Getting one of these wrong means someone finds out
//             hours late that they were booked.
//   STANDARD  worth a push, not worth interrupting for. The DEFAULT.
//   SILENT    bell row only, no push at all. Reserved for high-volume
//             ambient signal and for nudges — the two categories that,
//             delivered as pushes, teach people to disable notifications
//             entirely and thereby lose the INSTANT ones too.
//
// The map below is exhaustive by type: `Record<NotificationType, ...>` means
// adding a NotificationType without classifying it is a compile error, not a
// silent default. That is deliberate — the fallback in `classifyPriority`
// exists only for a value read back from the database that is no longer in
// the enum, and it resolves to STANDARD.
//
// **The fallback never resolves to SILENT.** Misclassifying something as
// SILENT means a real booking result silently never reaches a phone, which
// is the worst failure this file can produce; misclassifying as STANDARD
// costs one unnecessary buzz.
// =============================================================================

const PRIORITY_BY_TYPE: Record<NotificationType, NotificationPriority> = {
  // --- INSTANT: decisions the user is waiting on -------------------------
  APPLICATION_SHORTLISTED: NotificationPriorities.Instant,
  APPLICATION_REJECTED: NotificationPriorities.Instant,
  BOOKING_ISSUED: NotificationPriorities.Instant,
  BOOKING_ACCEPTED: NotificationPriorities.Instant,
  BOOKING_DECLINED: NotificationPriorities.Instant,
  BOOKING_CANCELLED: NotificationPriorities.Instant,
  // A cancellation and a shoot-day call are the two notifications whose
  // whole value is arriving before the user leaves the house.
  SHOOT_TODAY: NotificationPriorities.Instant,
  // The talent has been waiting on a human reviewer, sometimes for days,
  // and an approval unblocks everything else they can do on the platform.
  VERIFICATION_APPROVED: NotificationPriorities.Instant,
  VERIFICATION_REJECTED: NotificationPriorities.Instant,

  // --- STANDARD: worth a push, not worth interrupting for ----------------
  APPLICATION_WITHDRAWN: NotificationPriorities.Standard,
  BOOKING_COMPLETED: NotificationPriorities.Standard,
  MESSAGE_RECEIVED: NotificationPriorities.Standard,
  REVIEW_RECEIVED: NotificationPriorities.Standard,
  INVITE_RECEIVED: NotificationPriorities.Standard,
  SAVED_ROLE_DEADLINE: NotificationPriorities.Standard,
  SHOOT_REMINDER: NotificationPriorities.Standard,

  // --- SILENT: ambient signal and nudges ---------------------------------
  // The highest-volume notification in the system: an algorithm noticing a
  // new role resembles your profile. Nobody asked for it, it fires on every
  // publish that matches, and pushing it is the single fastest way to make
  // a talent mute the app — which would also mute BOOKING_ISSUED.
  ROLE_MATCHED: NotificationPriorities.Silent,
  // A shoot that moved changes the applicant's plans: instant.
  PROJECT_DATES_CHANGED: NotificationPriorities.Instant,
  // A nudge to leave a review. It is, by definition, not urgent; a phone
  // that buzzes for this has taught its owner that buzzing means nothing.
  RATING_REMINDER: NotificationPriorities.Silent,

  // QA 2026-11-02: moderation outcomes. A project decision is a result the
  // producer is waiting on; the rest are worth a push but not a shout.
  PROJECT_APPROVED: NotificationPriorities.Instant,
  PROJECT_REJECTED: NotificationPriorities.Instant,
  MODERATION_WARNING: NotificationPriorities.Standard,
  CONTENT_HIDDEN: NotificationPriorities.Standard,
  CONTENT_RESTORED: NotificationPriorities.Standard,
  REPORT_RESOLVED: NotificationPriorities.Standard,
  // ON-SET 2 (T-05): the talent asked for this alert and chose how often, so
  // unlike ROLE_MATCHED it earns a push. Not INSTANT: a new role is worth
  // knowing about, never worth interrupting for.
  SAVED_SEARCH_MATCH: NotificationPriorities.Standard,
  // ON-SET 2 (R-18): the producer is waiting on these picks to make casting
  // calls, so they push; STANDARD, not INSTANT, like every non-booking event.
  CLIENT_PICKS_RECEIVED: NotificationPriorities.Standard,
  // Round 4 set 2: the producer's approval is ending / has ended. Worth a
  // push (it decides whether new projects can go live), not an interruption.
  PRODUCER_VERIFICATION_EXPIRING: NotificationPriorities.Standard,
  PRODUCER_VERIFICATION_EXPIRED: NotificationPriorities.Standard,
  // Talent referral program: good news the talent did not wait for; a push,
  // never an interruption.
  REFERRAL_SEAT_EARNED: NotificationPriorities.Standard,
  // Round 4 set 3: a talent left one of the producer's projects (a block,
  // never named). Worth knowing to re-cast; not an interruption.
  TALENT_UNAVAILABLE: NotificationPriorities.Standard,
  // Round 4 simplification 02: a booking the producer counted on is off (a
  // block, never named). Same tier as BOOKING_CANCELLED: re-casting before
  // the shoot is the whole point of hearing it.
  PRODUCER_BOOKING_CANCELLED: NotificationPriorities.Instant,
  // UX phase B6: an invite to a project's team, and a teammate joining it.
  // Worth a push; nobody is waiting on either minute by minute.
  PROJECT_TEAM_INVITE: NotificationPriorities.Standard,
  PROJECT_TEAM_JOINED: NotificationPriorities.Standard,
};

/**
 * The delivery tier for a notification type.
 *
 * Called once, at write time, and the result is stored on the row. It is
 * never re-derived at read: the row records what we decided to do, and
 * re-deriving would let a later edit to this file rewrite history.
 */
export function classifyPriority(type: string): NotificationPriority {
  return (
    PRIORITY_BY_TYPE[type as NotificationType] ??
    NotificationPriorities.Standard
  );
}

/** Does this tier reach the phone at all? */
export function shouldPush(priority: NotificationPriority): boolean {
  return priority !== NotificationPriorities.Silent;
}
