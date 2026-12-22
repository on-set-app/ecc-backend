import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { BookingStatus } from "@prisma/client";

import {
  Events,
  type BookingEventPayload,
  type BookingListResult,
  type BookingView,
  type CancelBookingInput,
  type CompleteBookingInput,
  type CreatePaidAttestationInput,
  type DeclineBookingInput,
  type IssueBookingInput,
  type ListBookingsForProducerQuery,
  type ListBookingsForTalentQuery,
  hasShootEnded,
  toPlatformDay,
} from "@shared";

import { redactContactDetails } from "../../common/anti-leakage/anti-leakage";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../common/errors/app-error";
import {
  BookingActiveConflictError,
  BookingApplicationNotBookableError,
  BookingAttestationExistsError,
  BookingAttestationNotAllowedError,
  BookingClosedError,
  BookingInvalidTransitionError,
  BookingRoleFullError,
  RoleNotOpenError,
} from "../../common/errors/domain-errors";
import { isUniqueViolation } from "../../common/errors/prisma-errors";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";
import { consentWrite } from "../consent/consent-write";
import { ProducerRepository } from "../producer/producer.repository";
import { TalentRepository } from "../talent/talent.repository";

import { isBookingClosed, type BookingPair } from "./booking-closed";
import { toBookingView, type BookingWithEmbeds } from "./booking.mapper";
import { BookingRepository } from "./booking.repository";
import { emitSettled } from "../../common/events/emit-settled";

// =============================================================================
// BookingService — Sprint 5 aggregate root for the booking state machine.
// -----------------------------------------------------------------------------
// State machine:
//
//                            (producer)
//   SHORTLISTED ─── issue ───► ISSUED
//                                │ │
//                  (talent) accept│ │decline (talent)
//                                │ ▼
//                                │ DECLINED  (terminal, app stays SHORTLISTED,
//                                │             talent.declinedCount++)
//                                ▼
//                              ACCEPTED
//                                │ │
//                 (producer) complete│ │cancel (producer; also legal from ISSUED)
//                                │ ▼
//                                │ CANCELLED  (terminal, app reverts to
//                                │              SHORTLISTED, app.cancelledCount++)
//                                ▼
//                              COMPLETED  (terminal)
//
// Pay terms (agreedPayStatus, agreedPayAmountEgp) are snapshotted at issue
// time. Subsequent role edits don't affect the booking — what was offered
// is what gets paid. This is the contract.
//
// Events emitted:
//   booking.issued     → notifies talent of the offer
//   booking.accepted   → notifies producer
//   booking.declined   → notifies producer (with reason)
//   booking.cancelled  → notifies talent (with reason)
//   booking.completed  → notifies talent
//
// All transitions are atomic via BookingRepository's $transaction wrappers
// so the Booking + Application pair stays consistent.
//
// Round 4 simplification 02: while the talent has blocked the producer every
// action here (issue, accept, decline, cancel, complete, attestPayment)
// answers 403 BOOKING_CLOSED, checked before the state checks and again
// under the transaction's first lock (booking-closed.ts). Reads still work.
//
// UX phase B8 (docs/ux-phase/B8-settings.md): the offer may carry a reply-by
// day and usage terms (both optional, informational), and the talent may
// stamp their own side of an ACCEPTED booking: attendance confirmed, and the
// shoot done (same date rule as the producer's complete). Neither stamp moves
// the status, emits an event or notifies anyone, and the rating rule still
// waits for COMPLETED.
// =============================================================================

const FOLDER_TO_STATUSES: Record<
  NonNullable<ListBookingsForProducerQuery["folder"]>,
  readonly BookingStatus[]
> = {
  active: ["ISSUED", "ACCEPTED"],
  completed: ["COMPLETED"],
  cancelled: ["DECLINED", "CANCELLED"],
};

@Injectable()
export class BookingService {
  constructor(
    private readonly repo: BookingRepository,
    private readonly talents: TalentRepository,
    private readonly producers: ProducerRepository,
    private readonly events: EventEmitter2,
  ) {}

  // ===========================================================================
  // Producer surface
  // ===========================================================================

  /**
   * Producer issues a booking offer. Invariants:
   *   1. Producer owns the project the application's role belongs to
   *   2. Application status is SHORTLISTED (no fast-track from SUBMITTED)
   *   3. Role must still be open (closedAt === null, project PUBLISHED)
   *   4. No active booking already in flight for this (role, talent) pair
   * Pay terms snapshot from the role at issue time.
   */
  async issue(
    userId: string,
    applicationId: string,
    input: IssueBookingInput,
  ): Promise<BookingView> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError("Producer profile required to book");
    }

    const app = await this.repo.findApplicationForIssue(applicationId);
    if (!app) {
      throw new NotFoundError("Application not found");
    }

    // Ownership: producer must own the project
    if (app.role.project.producerId !== producer.id) {
      // 404 not 403 — don't leak existence of someone else's application
      throw new NotFoundError("Application not found");
    }
    // The talent blocked this producer: no new offer, whatever the state.
    if (app.talent.blockedProducers.includes(producer.id)) {
      throw new BookingClosedError();
    }

    // Source application must be SHORTLISTED. SUBMITTED → must shortlist
    // first (forces deliberate review). REJECTED/WITHDRAWN/BOOKED are
    // terminal/active and don't make sense as booking sources. A state
    // conflict, so 409 (QA 2026-11-02 P3); re-checked under a row lock in
    // the transaction below.
    if (app.status !== "SHORTLISTED") {
      throw this.notBookable(app.status);
    }

    // Role must still be open. Editing the role itself doesn't void
    // existing bookings (pay snapshot freezes terms), but offering a new
    // booking on a closed role is wrong.
    if (app.role.closedAt !== null) {
      throw new RoleNotOpenError("This role is closed");
    }
    if (app.role.project.status !== "PUBLISHED") {
      throw new RoleNotOpenError("This role is not currently published");
    }
    // UX phase B8: the reply-by day must still be ahead (today counts) and
    // not after the shoot's first day.
    const replyBy = input.replyBy
      ? checkReplyBy(input.replyBy, app.role.project.shootStart, new Date())
      : null;

    // Active-booking dedup: producer must cancel the existing offer first.
    const active = await this.repo.findActiveByRoleAndTalent(
      app.roleId,
      app.talentId,
    );
    if (active) {
      throw new BookingActiveConflictError(
        `An ${active.status.toLowerCase()} booking already exists for this talent on this role`,
      );
    }

    // Create. Pay snapshot frozen on the booking row. The check above is
    // the friendly path; under a race the partial unique index on
    // (applicationId) WHERE ISSUED/ACCEPTED decides, and the loser lands
    // here as P2002.
    let created: BookingWithEmbeds | null;
    try {
      created = await this.repo.issueInTransaction(
        applicationId,
        {
          role: { connect: { id: app.roleId } },
          talent: { connect: { id: app.talentId } },
          producer: { connect: { id: producer.id } },
          status: "ISSUED",
          agreedPayStatus: app.role.payStatus,
          agreedPayAmountEgp: app.role.payAmountEgp,
          // Q1.3: one contact-leak policy — offer notes are redacted like chat.
          note: redactContactDetails(input.note) ?? null,
          // UX phase B8: absent on old builds' offers, which store NULL.
          replyBy: replyBy ? new Date(`${replyBy}T00:00:00.000Z`) : null,
          usageTerms: redactContactDetails(input.usageTerms) ?? null,
        },
        { talentId: app.talentId, producerId: producer.id },
        consentWrite(userId, input.consents),
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BookingActiveConflictError(
          "A booking is already in flight for this application",
        );
      }
      throw err;
    }
    if (!created) {
      throw this.notBookable();
    }

    await this.emitBookingEvent(Events.BookingIssued, created, {
      // Notify talent — they need to accept or decline
      recipientUserId: await this.lookupTalentUserId(created.talentId),
    });

    return toBookingView(created, "full", { viewer: "producer" });
  }

  /**
   * Producer cancels a booking (ISSUED or ACCEPTED only). Application
   * reverts to SHORTLISTED so the producer can re-shortlist or pick
   * another candidate without the talent having to re-apply.
   */
  async cancel(
    userId: string,
    bookingId: string,
    input: CancelBookingInput,
  ): Promise<BookingView> {
    const booking = await this.expectProducerOwnership(userId, bookingId);
    this.assertOpen(booking);
    if (booking.status !== "ISSUED" && booking.status !== "ACCEPTED") {
      throw new BookingInvalidTransitionError(
        `Cannot cancel booking in ${booking.status.toLowerCase()} state`,
      );
    }
    // Guarded on the status read above: a cancel that raced an accept (or
    // a second cancel) fails here rather than overwriting what it never saw.
    const updated = await this.repo.cancelInTransaction(
      booking.id,
      booking.applicationId,
      booking.status,
      redactContactDetails(input.reason) ?? null,
      pairOf(booking),
    );
    if (!updated) {
      throw this.staleTransition("cancel");
    }

    await this.emitBookingEvent(Events.BookingCancelled, updated, {
      recipientUserId: await this.lookupTalentUserId(updated.talentId),
      reason: redactContactDetails(input.reason),
    });

    return toBookingView(updated, "full", { viewer: "producer" });
  }

  /**
   * Producer marks the booking complete after the shoot. ACCEPTED → COMPLETED
   * only. Application stays BOOKED (terminal happy state).
   */
  async complete(
    userId: string,
    bookingId: string,
    _input: CompleteBookingInput,
  ): Promise<BookingView> {
    const booking = await this.expectProducerOwnership(userId, bookingId);
    this.assertOpen(booking);
    if (booking.status !== "ACCEPTED") {
      throw new BookingInvalidTransitionError(
        `Can only complete ACCEPTED bookings (current: ${booking.status.toLowerCase()})`,
      );
    }
    // Q1.4 (QA F-14/P-34): completion unlocks two-way ratings and a public
    // credit, so it cannot precede the work.
    assertShootOver(booking);
    const updated = await this.repo.completeInTransaction(
      booking.id,
      booking.applicationId,
      pairOf(booking),
    );
    if (!updated) {
      throw this.staleTransition("complete");
    }

    await this.emitBookingEvent(Events.BookingCompleted, updated, {
      recipientUserId: await this.lookupTalentUserId(updated.talentId),
    });

    return toBookingView(updated, "full", { viewer: "producer" });
  }

  /**
   * Auto-complete sweep — flips ACCEPTED bookings to COMPLETED once the
   * project's shoot has been over for the grace window (see
   * BOOKING_AUTO_COMPLETE_GRACE_DAYS). Reuses the same `completeInTransaction`
   * + BookingCompleted event path as manual completion so notifications and
   * downstream Credits/Productions data populate identically.
   *
   * Returns the count of bookings transitioned. Logged by the cron caller.
   * Intentionally does not throw on per-booking failures — one bad row
   * shouldn't stall the entire daily sweep.
   *
   * A booking whose talent has blocked its producer is closed: it stays
   * ACCEPTED, skipped (not failed) until an unblock.
   */
  async autoCompleteEligibleBookings(
    graceWindowDays: number,
  ): Promise<{ count: number; failed: number }> {
    const eligible =
      await this.repo.findEligibleForAutoComplete(graceWindowDays);
    let count = 0;
    let failed = 0;
    for (const booking of eligible) {
      if (isBookingClosed(booking)) continue;
      try {
        const updated = await this.repo.completeInTransaction(
          booking.id,
          booking.applicationId,
          pairOf(booking),
        );
        // Completed by hand (or cancelled) since the sweep read it.
        if (!updated) continue;
        await this.emitBookingEvent(Events.BookingCompleted, updated, {
          recipientUserId: await this.lookupTalentUserId(updated.talentId),
        });
        count += 1;
      } catch (err) {
        // Blocked since the sweep read it: closed, not failed.
        if (err instanceof BookingClosedError) continue;
        // Per-booking failure isolates so the sweep continues. Operator
        // alerted via the cron summary log.
        failed += 1;
      }
    }
    return { count, failed };
  }

  /**
   * Producer-side single read (booking detail screen). The only read that
   * asks for the talent's allergies (profile phase B2): the mapper adds them
   * on an ACCEPTED booking, from the talent row this read already loads, so
   * the reveal costs no extra query.
   */
  async getOneForProducer(
    userId: string,
    bookingId: string,
  ): Promise<BookingView> {
    const booking = await this.expectProducerOwnership(userId, bookingId);
    return toBookingView(booking, "full", {
      viewer: "producer",
      talentAllergies: true,
    });
  }

  /** Producer-side list with folder filter and optional projectId scope. */
  async listForProducer(
    userId: string,
    query: ListBookingsForProducerQuery,
  ): Promise<BookingListResult> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError("Producer profile required");
    }
    const cursorId = decodeCursor(query.cursor)?.id;
    const statuses =
      query.folder === undefined ? [] : FOLDER_TO_STATUSES[query.folder];
    const rows = await this.repo.listForProducer(producer.id, {
      statuses,
      cursorId,
      limit: query.limit,
      projectId: query.projectId,
    });
    return this.paginate(rows, query.limit, "producer");
  }

  // ===========================================================================
  // Talent surface
  // ===========================================================================

  /** Talent accepts a booking offer. ISSUED → ACCEPTED. */
  async accept(userId: string, bookingId: string): Promise<BookingView> {
    const booking = await this.expectTalentOwnership(userId, bookingId);
    this.assertOpen(booking);
    if (booking.status !== "ISSUED") {
      throw new BookingInvalidTransitionError(
        `Can only accept ISSUED bookings (current: ${booking.status.toLowerCase()})`,
      );
    }
    // QA 2026-11-02: accept used to write the booking by id alone, so a
    // withdrawn or rejected application could still flip to BOOKED and N
    // offers on one role could all be accepted past its headcount. The
    // transaction now re-checks all three under row locks.
    const outcome = await this.repo.acceptInTransaction(
      booking.id,
      booking.applicationId,
      booking.roleId,
      pairOf(booking),
    );
    switch (outcome.kind) {
      case "ROLE_FULL":
        throw new BookingRoleFullError(
          "This role is already fully cast",
          "Every seat on this role has been filled.",
          { headcount: booking.role.headcount },
        );
      case "APPLICATION_NOT_BOOKABLE":
        throw this.notBookable();
      case "STALE":
        throw this.staleTransition("accept");
    }
    const updated = outcome.booking;

    await this.emitBookingEvent(Events.BookingAccepted, updated, {
      recipientUserId: await this.lookupProducerUserId(updated.producerId),
    });

    return toBookingView(updated, "full", { viewer: "talent" });
  }

  /** Talent declines a booking offer. ISSUED → DECLINED. */
  async decline(
    userId: string,
    bookingId: string,
    input: DeclineBookingInput,
  ): Promise<BookingView> {
    const booking = await this.expectTalentOwnership(userId, bookingId);
    this.assertOpen(booking);
    if (booking.status !== "ISSUED") {
      throw new BookingInvalidTransitionError(
        `Can only decline ISSUED bookings (current: ${booking.status.toLowerCase()})`,
      );
    }
    const updated = await this.repo.declineInTransaction(
      booking.id,
      booking.applicationId,
      redactContactDetails(input.reason) ?? null,
      pairOf(booking),
    );
    if (!updated) {
      throw this.staleTransition("decline");
    }

    await this.emitBookingEvent(Events.BookingDeclined, updated, {
      recipientUserId: await this.lookupProducerUserId(updated.producerId),
      reason: redactContactDetails(input.reason),
    });

    return toBookingView(updated, "full", { viewer: "talent" });
  }

  /**
   * Talent answers "were you paid on time?" on a completed paid booking.
   *
   * Write-once by design. A talent revising the answer after a follow-up
   * conversation with the producer is exactly the pressure this signal has
   * to be immune to — an editable answer is one a producer can lobby to
   * change. The counters on the producer are bumped in the same transaction
   * so the cached aggregate can never disagree with the rows.
   *
   * Restricted to PAID bookings: "paid on time" has no meaning for an unpaid
   * or deferred engagement, and letting one be attested would put a
   * meaningless data point into a public percentage.
   */
  async attestPayment(
    userId: string,
    bookingId: string,
    input: CreatePaidAttestationInput,
  ): Promise<BookingView> {
    const booking = await this.expectTalentOwnership(userId, bookingId);
    this.assertOpen(booking);

    if (booking.status !== "COMPLETED" || booking.agreedPayStatus !== "PAID") {
      throw new BookingAttestationNotAllowedError(
        "Payment attestation is only available on completed paid bookings",
      );
    }
    if (booking.paidOnTime !== null) {
      throw new BookingAttestationExistsError(
        "This booking has already been attested",
      );
    }

    const updated = await this.repo.attestPaymentInTransaction(
      booking.id,
      booking.applicationId,
      pairOf(booking),
      input.paidOnTime,
    );

    return toBookingView(updated, "full", { viewer: "talent" });
  }

  /**
   * UX phase B8: the booked talent confirms they will be there. ACCEPTED
   * only (409 BOOKING_INVALID_TRANSITION otherwise). A repeat answers the
   * booking with the first time, whatever has happened to it since (a retry
   * after the producer completed is not an error). No event and no
   * notification: the producer reads it on the booking.
   */
  async confirmAttendance(
    userId: string,
    bookingId: string,
  ): Promise<BookingView> {
    const booking = await this.expectTalentOwnership(userId, bookingId);
    this.assertOpen(booking);
    if (booking.talentAttendanceConfirmedAt) {
      return toBookingView(booking, "full", { viewer: "talent" });
    }
    if (booking.status !== "ACCEPTED") {
      throw new BookingInvalidTransitionError(
        `Can only confirm attendance on ACCEPTED bookings (current: ${booking.status.toLowerCase()})`,
      );
    }
    return this.stampTalentSide(booking, "talentAttendanceConfirmedAt");
  }

  /**
   * UX phase B8: the talent's side of "the shoot is done". ACCEPTED and the
   * shoot over by the producer's rule (assertShootOver); records
   * talentCompletedAt only. The status, completedAt, the producer's complete
   * and the auto-complete sweep are untouched, and so is the rating rule
   * (COMPLETED only): an ACCEPTED booking can still be cancelled, and a
   * rating must never hang off a cancelled one. A repeat answers the booking
   * with the first time, whatever has happened to it since.
   */
  async completeAsTalent(
    userId: string,
    bookingId: string,
  ): Promise<BookingView> {
    const booking = await this.expectTalentOwnership(userId, bookingId);
    this.assertOpen(booking);
    if (booking.talentCompletedAt) {
      return toBookingView(booking, "full", { viewer: "talent" });
    }
    if (booking.status !== "ACCEPTED") {
      throw new BookingInvalidTransitionError(
        `Can only mark ACCEPTED bookings done (current: ${booking.status.toLowerCase()})`,
      );
    }
    assertShootOver(booking);
    return this.stampTalentSide(booking, "talentCompletedAt");
  }

  private async stampTalentSide(
    booking: BookingWithEmbeds,
    column: "talentAttendanceConfirmedAt" | "talentCompletedAt",
  ): Promise<BookingView> {
    const updated = await this.repo.stampTalentSideInTransaction(
      booking.id,
      booking.applicationId,
      pairOf(booking),
      column,
    );
    if (!updated) throw this.staleTransition("update");
    return toBookingView(updated, "full", { viewer: "talent" });
  }

  /** Talent-side single read (booking detail screen). */
  async getOneForTalent(
    userId: string,
    bookingId: string,
  ): Promise<BookingView> {
    const booking = await this.expectTalentOwnership(userId, bookingId);
    return toBookingView(booking, "full", { viewer: "talent" });
  }

  /** Talent-side list (used inside the applications screen + detail). */
  async listForTalent(
    userId: string,
    query: ListBookingsForTalentQuery,
  ): Promise<BookingListResult> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) {
      throw new ForbiddenError("Talent profile required");
    }
    const cursorId = decodeCursor(query.cursor)?.id;
    const statuses =
      query.folder === undefined ? [] : FOLDER_TO_STATUSES[query.folder];
    const rows = await this.repo.listForTalent(talent.id, {
      statuses,
      cursorId,
      limit: query.limit,
    });
    return this.paginate(rows, query.limit, "talent");
  }

  /**
   * Latest booking for an application, as a wire view with the role
   * preview embedded. Consumed by MessagingService to hydrate the
   * thread-detail offer card — the ONLY cross-module read surface
   * messaging gets (per ADR-003, services are the contact point).
   */
  async findLatestViewForApplication(
    applicationId: string,
    side: "talent" | "producer" | "unknown" = "unknown",
  ): Promise<BookingView | null> {
    const row = await this.repo.findLatestForApplication(applicationId);
    // 'role' embed: the thread card needs role/pay/note only — the
    // counterparty is already in the thread header, so talent/producer
    // previews would be redundant payload on every thread-detail read.
    // Viewer deliberately left 'unknown': this card renders inside a thread
    // that BOTH parties read, so there is no single audience to reveal the
    // shoot address to. The talent sees it on their booking detail instead.
    // `side` only says who cancelled it from the reader's side (round 4
    // simplification 02: cancelledByViewer, the talent's cancelReasonCode).
    return row ? toBookingView(row, "role", { side }) : null;
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /** 403 BOOKING_CLOSED while the talent has blocked the producer. */
  private assertOpen(booking: BookingWithEmbeds): void {
    if (isBookingClosed(booking)) throw new BookingClosedError();
  }

  /** The booking moved between the read and the guarded write. */
  private staleTransition(verb: string): BookingInvalidTransitionError {
    return new BookingInvalidTransitionError(
      `Cannot ${verb} this booking`,
      "The booking changed while this request was in flight.",
    );
  }

  /** `status` is omitted when the change was only seen under the lock. */
  private notBookable(status?: string): BookingApplicationNotBookableError {
    return new BookingApplicationNotBookableError(
      "This application can no longer be booked",
      "Only shortlisted applications can be booked.",
      status ? { applicationStatus: status } : {},
    );
  }

  private paginate(
    rows: BookingWithEmbeds[],
    limit: number,
    embed: "talent" | "producer",
  ): BookingListResult {
    const hasMore = rows.length > limit;
    // The embed axis and the viewer axis coincide on the list reads — a
    // talent's list embeds the producer and vice versa — so the reveal is
    // safe to derive here. The 'full' reads above cannot do this, which is
    // why they pass `viewer` by hand.
    const items = (hasMore ? rows.slice(0, limit) : rows).map((r) =>
      toBookingView(r, embed, { viewer: embed }),
    );
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    return { items, nextCursor };
  }

  private async expectProducerOwnership(
    userId: string,
    bookingId: string,
  ): Promise<BookingWithEmbeds> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError("Producer profile required");
    }
    const booking = await this.repo.findById(bookingId);
    if (!booking) throw new NotFoundError("Booking not found");
    if (booking.producerId !== producer.id) {
      throw new NotFoundError("Booking not found");
    }
    return booking;
  }

  private async expectTalentOwnership(
    userId: string,
    bookingId: string,
  ): Promise<BookingWithEmbeds> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) {
      throw new ForbiddenError("Talent profile required");
    }
    const booking = await this.repo.findById(bookingId);
    if (!booking) throw new NotFoundError("Booking not found");
    if (booking.talentId !== talent.id) {
      throw new NotFoundError("Booking not found");
    }
    return booking;
  }

  /**
   * Resolve the user id for a talent profile id. The notification listener
   * needs the user id (not the talent profile id) since notifications hang
   * off the User model. Done lazily per-event so we don't pollute the
   * BookingWithEmbeds shape with a `talent.user` join just for events.
   */
  private async lookupTalentUserId(talentId: string): Promise<string> {
    const talent = await this.talents.findById(talentId);
    if (!talent) {
      // This should never happen — the talent must exist for the booking
      // to exist in the first place — but guard just in case.
      throw new NotFoundError("Talent not found while emitting event");
    }
    return talent.userId;
  }

  private async lookupProducerUserId(producerId: string): Promise<string> {
    const producer = await this.producers.findById(producerId);
    if (!producer) {
      throw new NotFoundError("Producer not found while emitting event");
    }
    return producer.userId;
  }

  private async emitBookingEvent(
    event: (typeof Events)[keyof typeof Events],
    booking: BookingWithEmbeds,
    extras: { recipientUserId: string; reason?: string | undefined },
  ): Promise<void> {
    const payload: BookingEventPayload = {
      bookingId: booking.id,
      applicationId: booking.applicationId,
      roleId: booking.roleId,
      talentId: booking.talentId,
      producerId: booking.producerId,
      recipientUserId: extras.recipientUserId,
      roleTitle: booking.role.title,
      projectTitle: booking.role.project.title,
      producerCompanyName: booking.producer.companyName,
      talentDisplayName: booking.talent.displayName,
      reason: extras.reason,
    };
    await emitSettled(this.events, event, payload);
  }
}

function pairOf(booking: BookingWithEmbeds): BookingPair {
  return { talentId: booking.talentId, producerId: booking.producerId };
}

/**
 * The shoot is over: a project without dates is trusted; one with dates must
 * have ended. Over = the last shoot day has ended in Cairo (shootEnd is
 * stored at T00:00Z of that day, so a raw instant compare opened it a day
 * early). The producer's complete and, since UX phase B8, the talent's.
 */
function assertShootOver(booking: BookingWithEmbeds): void {
  const shootEnd =
    booking.role.project.shootEnd ?? booking.role.project.shootStart;
  if (shootEnd && !hasShootEnded(shootEnd, new Date())) {
    throw new BookingInvalidTransitionError(
      "Cannot complete a booking before the shoot ends",
      `The shoot ends on ${toPlatformDay(shootEnd)}.`,
      { shootEnd: shootEnd.toISOString() },
    );
  }
}

/**
 * UX phase B8: an offer's reply-by day (`YYYY-MM-DD`, Cairo), checked against
 * today and the shoot's first day. Today is allowed (the day is open until it
 * ends, like an apply deadline); a day after the shoot starts is not. 400
 * VALIDATION_FAILED naming the field, as the input pipe would.
 */
export function checkReplyBy(
  replyBy: string,
  shootStart: Date | null,
  now: Date,
): string {
  const today = toPlatformDay(now);
  if (replyBy < today) {
    throw new ValidationError(
      "Request validation failed",
      "replyBy cannot be before today",
      { field: "replyBy", today },
    );
  }
  const firstShootDay = shootStart ? toPlatformDay(shootStart) : null;
  if (firstShootDay && replyBy > firstShootDay) {
    throw new ValidationError(
      "Request validation failed",
      "replyBy cannot be after the shoot starts",
      { field: "replyBy", shootStart: firstShootDay },
    );
  }
  return replyBy;
}
