import { z } from "zod";

import {
  BookingStatusValues,
  PayStatusValues,
  ShootModeValues,
} from "../enums";

import { actionConsentsInput } from "./consent";
import { SafeTextField } from "./safe-text";
import { isCalendarDay } from "./talent";

// =============================================================================
// Booking — Sprint 5 aggregate.
// -----------------------------------------------------------------------------
// State machine:
//   ISSUED ─► ACCEPTED ─► COMPLETED
//   ISSUED ─► DECLINED
//   ISSUED|ACCEPTED ─► CANCELLED
//
// Pay snapshot (`agreedPayStatus`, `agreedPayAmountEgp`) is frozen at issue
// time so role edits don't drift the contract. The talent has explicit
// agency: producer ISSUEs an offer, talent ACCEPTs or DECLINES.
//
// No payment processing on this aggregate — money flows off-platform.
// =============================================================================

// ---------------------------------------------------------------------------
// Write inputs
// ---------------------------------------------------------------------------

/**
 * `POST /v1/applications/:id/book` — producer issues a booking offer for a
 * shortlisted application. Pay terms snapshot from the role; producer can
 * append an optional note (e.g. shoot date confirmation).
 */
export const BOOKING_USAGE_TERMS_MAX = 1000;

export const IssueBookingInput = z.object({
  note: z.string().trim().max(1000).optional(),
  // UX phase B5: the send-offer screen's tick, stored with the booking.
  consents: actionConsentsInput("BOOKING_ISSUE").optional(),
  /**
   * UX phase B8: the Cairo calendar day (`YYYY-MM-DD`) the producer asks for
   * an answer by. From today up to the shoot's first day when the project
   * has dates (checked by the service: 400 VALIDATION_FAILED, params.field
   * "replyBy"). Informational only: the offer can still be accepted after it.
   */
  replyBy: z
    .string()
    .refine(isCalendarDay, { message: "replyBy must be YYYY-MM-DD" })
    .optional(),
  /**
   * UX phase B8: usage rights / usage terms, free text. Invisible characters
   * stripped, trimmed, at most 1000; contact details redacted like the note.
   * Empty after trimming = not set.
   */
  usageTerms: SafeTextField(0, BOOKING_USAGE_TERMS_MAX)
    .transform((value) => (value === "" ? undefined : value))
    .optional(),
});
export type IssueBookingInput = z.infer<typeof IssueBookingInput>;

/**
 * `POST /v1/bookings/:id/accept` — talent accepts the booking. No body
 * payload; the action is the verb. Returned BookingView reflects ACCEPTED.
 */
export const AcceptBookingInput = z.object({}).strict();
export type AcceptBookingInput = z.infer<typeof AcceptBookingInput>;

/**
 * `POST /v1/bookings/:id/decline` — talent declines. Optional reason
 * surfaces in the producer's notification body so they understand the
 * decline (schedule conflict, pay too low, etc.).
 */
export const DeclineBookingInput = z.object({
  reason: z.string().trim().max(500).optional(),
});
export type DeclineBookingInput = z.infer<typeof DeclineBookingInput>;

/**
 * `POST /v1/bookings/:id/cancel` — producer cancels (only legal from
 * ISSUED or ACCEPTED). Reason is surfaced to the talent so they have a
 * paper trail of why the gig fell through.
 */
export const CancelBookingInput = z.object({
  reason: z.string().trim().max(500).optional(),
});
export type CancelBookingInput = z.infer<typeof CancelBookingInput>;

/**
 * `POST /v1/bookings/:id/complete` — producer marks the gig done after the
 * shoot. Terminal transition; no further state changes allowed.
 */
export const CompleteBookingInput = z.object({}).strict();
export type CompleteBookingInput = z.infer<typeof CompleteBookingInput>;

/**
 * UX phase B8: `POST /v1/bookings/me/:id/confirm-attendance` — the booked
 * talent confirms they will be there. ACCEPTED only; a repeat keeps the first
 * time. No body.
 */
export const ConfirmAttendanceInput = z.object({}).strict();
export type ConfirmAttendanceInput = z.infer<typeof ConfirmAttendanceInput>;

/**
 * UX phase B8: `POST /v1/bookings/me/:id/complete` — the talent's side of
 * "the shoot is done". ACCEPTED, shoot over (the producer's date rule); the
 * status does not move. A repeat keeps the first time. No body.
 */
export const TalentCompleteBookingInput = z.object({}).strict();
export type TalentCompleteBookingInput = z.infer<
  typeof TalentCompleteBookingInput
>;

/**
 * Bookings and messages phase: `PATCH /v1/bookings/:id/shoot-plan` — the
 * producer shares or changes the shoot plan of an ACCEPTED booking: when to
 * arrive and how to prepare. The talent reads it on their booking.
 *
 * Each key is optional: absent leaves it as it is, null clears it (so does an
 * empty `prepNotes`). Send at least one. `callTime` is an instant with an
 * offset or Z (e.g. `2027-01-12T08:00:00+02:00`); show it in Cairo time.
 * `prepNotes` is free text: invisible characters stripped, trimmed, at most
 * 1000. Not redacted: the talent has accepted, so contact details are allowed
 * (as in the thread at that stage).
 *
 * Errors: 409 BOOKING_INVALID_TRANSITION unless ACCEPTED; 403 BOOKING_CLOSED
 * while the talent has blocked the producer; 403/404 as the other producer
 * booking actions (a team member needs BOOKING_MANAGE).
 */
export const BOOKING_PREP_NOTES_MAX = 1000;

export const UpdateShootPlanInput = z
  .object({
    callTime: z.string().datetime({ offset: true }).nullable().optional(),
    prepNotes: SafeTextField(0, BOOKING_PREP_NOTES_MAX)
      .transform((value) => (value === "" ? null : value))
      .nullable()
      .optional(),
  })
  .strict()
  .refine(
    (input) => input.callTime !== undefined || input.prepNotes !== undefined,
    { message: "Send callTime or prepNotes" },
  );
export type UpdateShootPlanInput = z.infer<typeof UpdateShootPlanInput>;

// ---------------------------------------------------------------------------
// Producer-side list query (mirrors ApplicationFolder shape from Sprint 4)
// ---------------------------------------------------------------------------

export const ListBookingsForProducerQuery = z.object({
  // active = ISSUED + ACCEPTED, the producer's working set
  // completed = COMPLETED, the historical archive
  // cancelled = DECLINED + CANCELLED, the post-mortem bucket
  folder: z.enum(["active", "completed", "cancelled"]).optional(),
  // Scope to a single project when provided — useful when drilling in
  // from the producer's project detail screen.
  projectId: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListBookingsForProducerQuery = z.infer<
  typeof ListBookingsForProducerQuery
>;

// Talent's "my bookings" sits inline on the applications screen, so it
// doesn't need a separate route — but for symmetry and future flexibility
// we expose `GET /v1/bookings/me` with a similar folder filter.
export const ListBookingsForTalentQuery = z.object({
  folder: z.enum(["active", "completed", "cancelled"]).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListBookingsForTalentQuery = z.infer<
  typeof ListBookingsForTalentQuery
>;

// ---------------------------------------------------------------------------
// Read views
// ---------------------------------------------------------------------------

/** Compact role + project + producer context for the booking card. */
export const BookingRolePreview = z.object({
  id: z.string(),
  title: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  category: z.string(),
  city: z.string(),
  governorate: z.string(),
  /**
   * ON-SET Phase 8 — the shoot's street address, **revealed conditionally**.
   *
   * Null unless the booking this preview hangs off is ACCEPTED or COMPLETED.
   * An address is where a named person will be at a known time; before the
   * talent has actually agreed to be there, nobody has established a reason
   * to hand it out. On a producer-side read it is always null — the producer
   * reads their own address from ProjectView.
   *
   * Null is therefore ambiguous by design: it means "not yours to see yet"
   * OR "not filled in". The client must never render the difference, because
   * distinguishing them would leak the fact that an address exists.
   */
  addressLine: z.string().nullable(),
  // Production round 1 — the map pin. Same reveal rule as addressLine,
  // decided by the same flag: null unless the booking is ACCEPTED.
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  shootStart: z.string().datetime().nullable(),
  shootEnd: z.string().datetime().nullable(),
  // Production round 1 — DAYS: the shoot is exactly shootDays (YYYY-MM-DD);
  // RANGE: every day in shootStart..shootEnd, shootDays [].
  shootMode: z.enum(ShootModeValues),
  shootDays: z.array(z.string()),
});
export type BookingRolePreview = z.infer<typeof BookingRolePreview>;

/** Talent preview shown on the producer-side booking row. */
export const BookingTalentPreview = z.object({
  id: z.string(),
  displayName: z.string(),
  primaryPhotoUrl: z.string().url().nullable(),
  city: z.string(),
  governorate: z.string(),
});
export type BookingTalentPreview = z.infer<typeof BookingTalentPreview>;

/** Producer preview shown on the talent-side booking row. */
export const BookingProducerPreview = z.object({
  id: z.string(),
  companyName: z.string(),
  verified: z.boolean(),
});
export type BookingProducerPreview = z.infer<typeof BookingProducerPreview>;

export const BookingView = z.object({
  id: z.string(),
  applicationId: z.string(),
  roleId: z.string(),
  talentId: z.string(),
  producerId: z.string(),
  status: z.enum(BookingStatusValues),
  // Frozen contract terms
  agreedPayStatus: z.enum(PayStatusValues),
  agreedPayAmountEgp: z.number().int().nullable(),
  note: z.string().nullable(),
  // Reasons surfaced when the booking ends in a non-happy terminal state
  declineReason: z.string().nullable(),
  cancellationReason: z.string().nullable(),
  /**
   * Round 4 simplification 02 — "BLOCKED" when the talent's block cancelled
   * the booking (its shoot had not ended). Talent's reads only: the
   * producer's always read null, and a block cancel leaves
   * `cancellationReason` null for both.
   */
  cancelReasonCode: z.literal("BLOCKED").nullable(),
  /**
   * Round 4 simplification 02 — true only when the reader's own action
   * cancelled the booking: the producer's cancel (or a reject /
   * un-shortlist that cancelled the offer) for the producer, a withdrawal
   * for the talent. False for the other side, for a block cancel (both
   * sides), for a platform cancel and on any booking not CANCELLED. The app
   * says "You cancelled this booking." only when it is true.
   */
  cancelledByViewer: z.boolean(),
  /**
   * Round 4 simplification 02 — true while the booking's talent has blocked
   * its producer: every action on it answers 403 BOOKING_CLOSED, so the app
   * hides them. Same value for both sides and it says nothing about why.
   * False again after an unblock.
   */
  closed: z.boolean(),
  // Lifecycle timestamps — only the relevant ones are populated based on
  // status; the rest are null. Mobile uses these to render the timeline.
  issuedAt: z.string().datetime(),
  acceptedAt: z.string().datetime().nullable(),
  declinedAt: z.string().datetime().nullable(),
  cancelledAt: z.string().datetime().nullable(),
  completedAt: z.string().datetime().nullable(),
  // Embedded previews — populated based on the request context. The
  // bare `POST /book` response embeds role + producer + talent so the
  // mobile client can render the confirmation sheet without a follow-up
  // fetch.
  role: BookingRolePreview.nullable(),
  talent: BookingTalentPreview.nullable(),
  producer: BookingProducerPreview.nullable(),
  /**
   * Profile phase B2 — the talent's allergies, so the producer running the
   * shoot can keep them safe. Only on GET /v1/bookings/:id, read by that
   * booking's producer while it is ACCEPTED (and the talent has not blocked
   * them); null when the talent listed none. The key is ABSENT everywhere
   * else: other statuses, the talent's own reads, lists, write responses and
   * the thread offer card.
   */
  talentAllergies: z.string().nullable().optional(),
  /**
   * UX phase B3b — the project owner's account phone, for the booked talent.
   * Only on the talent's own reads (GET /v1/bookings/me/:id and the rows of
   * GET /v1/bookings/me): the phone while the booking is ACCEPTED and the
   * talent has not blocked the producer, null otherwise (and when the
   * account has no phone). ABSENT everywhere else: producer and admin
   * reads, write responses and the thread offer card.
   */
  producerPhone: z.string().nullable().optional(),
  // ON-SET Phase 6 — paid-on-time attestation. Null means "not answered";
  // it does NOT mean "not paid". Only the talent on a COMPLETED, PAID
  // booking can write it, and only once.
  paidOnTime: z.boolean().nullable(),
  paidOnTimeAt: z.string().datetime().nullable(),
  /**
   * UX phase B8 — the offer's reply-by day (`YYYY-MM-DD`, Cairo), or null.
   * Both sides. Informational: no status depends on it.
   */
  replyBy: z.string().nullable(),
  /**
   * UX phase B8 — true once the reply-by day has ended in Cairo (the day
   * itself counts as on time); false when there is none. Computed at read.
   */
  replyByPassed: z.boolean(),
  /** UX phase B8 — usage rights / terms from the offer (redacted), or null. */
  usageTerms: z.string().nullable(),
  /** UX phase B8 — when the talent confirmed attendance, or null. */
  talentAttendanceConfirmedAt: z.string().datetime().nullable(),
  /**
   * UX phase B8 — when the talent marked the shoot done, or null. The
   * talent's side only: `status` and `completedAt` stay the producer's (or
   * the auto-complete sweep's).
   */
  talentCompletedAt: z.string().datetime().nullable(),
  /**
   * Bookings and messages phase — the shoot plan (PATCH
   * /v1/bookings/:id/shoot-plan): `callTime`, when to arrive (an instant, UTC
   * here; show it in Cairo time), and `prepNotes`, how to prepare. Null until
   * the producer shares them, which they can do once the booking is
   * ACCEPTED. The same for both sides on every booking read. Optional only
   * for older servers.
   */
  callTime: z.string().datetime().nullable().optional(),
  prepNotes: z.string().nullable().optional(),
  /**
   * Bookings and messages phase — the booking's message thread (one per
   * application), for "Message talent" / "Message producer": open
   * GET /v1/threads/:threadId. Null when the application has no thread. On
   * the producer's and the talent's booking reads and write responses;
   * absent on the thread offer card (the reader is already in the thread).
   */
  threadId: z.string().nullable().optional(),
  /**
   * @deprecated Calendar removed in round 4 set 2; always no-conflict; field
   * removed next release. Always null — see dto/conflict.ts.
   */
  conflict: z.null(),
});
export type BookingView = z.infer<typeof BookingView>;

/**
 * Talent answer to "were you paid on time?".
 *
 * Deliberately a bare boolean with no free text: the aggregate is a
 * self-reported signal shown in a producer's trust card, and a comment
 * field would turn it into an unmoderated public review under a different
 * name. Ratings already exist for that, with double-blind rules this does
 * not have.
 */
export const CreatePaidAttestationInput = z.object({
  paidOnTime: z.boolean(),
});
export type CreatePaidAttestationInput = z.infer<
  typeof CreatePaidAttestationInput
>;

export const BookingListResult = z.object({
  items: z.array(BookingView),
  nextCursor: z.string().nullable(),
});
export type BookingListResult = z.infer<typeof BookingListResult>;
