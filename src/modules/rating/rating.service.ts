import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";

import type {
  BookingRatingsView,
  CreateRatingInput,
  RatingCreatedPayload,
  RatingView,
} from "@shared";
import { Events, RatingDirections } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import {
  BookingClosedError,
  ReviewAlreadyExistsError,
  ReviewNotEligibleError,
} from "../../common/errors/domain-errors";
import { sanitizeMessageBody } from "../../common/anti-leakage/anti-leakage";
import { isBookingClosed } from "../booking/booking-closed";

import { toRatingView } from "./rating.mapper";
import { RatingRepository, type BookingForRating } from "./rating.repository";

import type { RatingDirection } from "@prisma/client";
import { emitSettled } from "../../common/events/emit-settled";

// =============================================================================
// RatingService — Sprint 10 marketplace trust.
// -----------------------------------------------------------------------------
// Rules:
//   - Only the booking's two participants can rate; everyone else gets a
//     404 (existence leak guard, same convention as messaging).
//   - Only COMPLETED bookings are ratable (ReviewNotEligibleError).
//   - One rating per side per booking (ReviewAlreadyExistsError; the DB
//     unique on (bookingId, direction) backstops races).
//   - Comments run through the same anti-leakage sanitizer as chat.
//   - Reads are double-blind: the counterparty's rating stays hidden
//     until the caller has submitted their own.
//   - Round 4 simplification 02: no rating, from either side, while the
//     talent has blocked the producer (403 BOOKING_CLOSED, checked first and
//     again in the write's transaction). Reads still work.
// =============================================================================

type ParticipantSide = "TALENT" | "PRODUCER";

@Injectable()
export class RatingService {
  constructor(
    private readonly repo: RatingRepository,
    private readonly events: EventEmitter2,
  ) {}

  async submit(
    userId: string,
    bookingId: string,
    input: CreateRatingInput,
  ): Promise<RatingView> {
    const { booking, side } = await this.expectParticipant(userId, bookingId);

    if (isBookingClosed(booking)) throw new BookingClosedError();
    if (booking.status !== "COMPLETED") {
      throw new ReviewNotEligibleError(
        "Ratings can only be submitted after the booking is completed.",
      );
    }

    const direction = directionOf(side);
    const existing = await this.repo.findByBooking(bookingId);
    if (existing.some((r) => r.direction === direction)) {
      throw new ReviewAlreadyExistsError(
        "You have already rated this booking.",
      );
    }

    // Same anti-leakage policy as chat: strip phones/emails/URLs, keep
    // the row but flag it for the moderation queue.
    const sanitized =
      input.comment !== undefined ? sanitizeMessageBody(input.comment) : null;

    const created = await this.repo.createAndRecalcAggregates({
      bookingId,
      direction,
      talentId: booking.talentId,
      producerId: booking.producerId,
      score: input.score,
      comment: sanitized?.body ?? null,
      flagged: (sanitized?.detected.length ?? 0) > 0,
    });

    const payload: RatingCreatedPayload = {
      ratingId: created.id,
      bookingId,
      applicationId: booking.applicationId,
      recipientUserId:
        side === "TALENT" ? booking.producer.userId : booking.talent.userId,
      raterDisplayName:
        side === "TALENT"
          ? booking.talent.displayName
          : booking.producer.companyName,
      roleTitle: booking.role.title,
      projectTitle: booking.role.project.title,
    };
    await emitSettled(this.events, Events.RatingCreated, payload);

    return toRatingView(created);
  }

  async forBooking(
    userId: string,
    bookingId: string,
  ): Promise<BookingRatingsView> {
    const { side } = await this.expectParticipant(userId, bookingId);
    const ratings = await this.repo.findByBooking(bookingId);

    const myDirection = directionOf(side);
    const mine = ratings.find((r) => r.direction === myDirection) ?? null;
    const other = ratings.find((r) => r.direction !== myDirection) ?? null;

    return {
      mine: mine ? toRatingView(mine) : null,
      // Double-blind: reveal the counterparty's rating only after the
      // caller has submitted their own.
      counterparty: mine && other ? toRatingView(other) : null,
      counterpartySubmitted: other !== null,
    };
  }

  /** 404 (not 403) on non-participants so booking ids don't leak. */
  private async expectParticipant(
    userId: string,
    bookingId: string,
  ): Promise<{ booking: BookingForRating; side: ParticipantSide }> {
    const booking = await this.repo.findBooking(bookingId);
    if (!booking) throw new NotFoundError("Booking not found");
    if (booking.talent.userId === userId) {
      return { booking, side: "TALENT" };
    }
    if (booking.producer.userId === userId) {
      return { booking, side: "PRODUCER" };
    }
    throw new NotFoundError("Booking not found");
  }
}

function directionOf(side: ParticipantSide): RatingDirection {
  return side === "TALENT"
    ? RatingDirections.TalentRatesProducer
    : RatingDirections.ProducerRatesTalent;
}
