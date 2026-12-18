import { Injectable } from "@nestjs/common";
import { Prisma, type Rating, type RatingDirection } from "@prisma/client";

import {
  RATING_RECOMMEND_MIN_COUNT,
  RATING_RECOMMEND_THRESHOLD,
} from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";
import { assertBookingOpen } from "../booking/booking-closed";

// =============================================================================
// RatingRepository — data access for booking ratings + cached aggregates.
// -----------------------------------------------------------------------------
// The create path is transactional: the rating row and the subject
// profile's cached ratingAvg/ratingCount always move together, so the
// public profiles can serve reputation without an aggregate query.
// =============================================================================

/** Booking context needed to authorize + notify a rating submission. */
export type BookingForRating = Prisma.BookingGetPayload<{
  include: {
    talent: {
      select: {
        id: true;
        userId: true;
        displayName: true;
        blockedProducers: true;
      };
    };
    producer: { select: { id: true; userId: true; companyName: true } };
    role: { select: { title: true; project: { select: { title: true } } } };
  };
}>;

export interface CreateRatingData {
  readonly bookingId: string;
  readonly direction: RatingDirection;
  readonly talentId: string;
  readonly producerId: string;
  readonly score: number;
  readonly comment: string | null;
  readonly flagged: boolean;
}

@Injectable()
export class RatingRepository {
  constructor(private readonly prisma: PrismaService) {}

  findBooking(bookingId: string): Promise<BookingForRating | null> {
    return this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        talent: {
          select: {
            id: true,
            userId: true,
            displayName: true,
            blockedProducers: true,
          },
        },
        producer: { select: { id: true, userId: true, companyName: true } },
        role: { select: { title: true, project: { select: { title: true } } } },
      },
    });
  }

  findByBooking(bookingId: string): Promise<Rating[]> {
    return this.prisma.rating.findMany({ where: { bookingId } });
  }

  /**
   * Create the rating and refresh the subject profile's cached
   * aggregates in one transaction. The aggregate is recomputed from the
   * Rating table (not incremented) so it self-heals from any drift.
   *
   * Round 4 simplification 02: throws BOOKING_CLOSED while the talent has
   * blocked the producer. The talent row is locked first, FOR NO KEY UPDATE
   * like the block's own first lock (TalentBlockRepository.lockTalent), so a
   * rating and a block on the pair run one after the other and the check
   * reads what a block before it committed.
   */
  createAndRecalcAggregates(data: CreateRatingData): Promise<Rating> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "TalentProfile" WHERE "id" = ${data.talentId} FOR NO KEY UPDATE`,
      );
      await assertBookingOpen(tx, data);
      const rating = await tx.rating.create({
        data: {
          bookingId: data.bookingId,
          direction: data.direction,
          talentId: data.talentId,
          producerId: data.producerId,
          score: data.score,
          comment: data.comment,
          flagged: data.flagged,
        },
      });

      if (data.direction === "PRODUCER_RATES_TALENT") {
        const agg = await tx.rating.aggregate({
          where: {
            talentId: data.talentId,
            direction: "PRODUCER_RATES_TALENT",
          },
          _avg: { score: true },
          _count: true,
        });
        // Recommendation % = share of ratings scoring ≥ threshold. Stays
        // null below the minimum sample size so a single 5-star review
        // never renders "100% recommended".
        const recommendCount = await tx.rating.count({
          where: {
            talentId: data.talentId,
            direction: "PRODUCER_RATES_TALENT",
            score: { gte: RATING_RECOMMEND_THRESHOLD },
          },
        });
        const ratingRecommendPct =
          agg._count >= RATING_RECOMMEND_MIN_COUNT
            ? Math.round((100 * recommendCount) / agg._count)
            : null;
        await tx.talentProfile.update({
          where: { id: data.talentId },
          data: {
            ratingAvg: agg._avg.score,
            ratingCount: agg._count,
            ratingRecommendPct,
          },
        });
      } else {
        const agg = await tx.rating.aggregate({
          where: {
            producerId: data.producerId,
            direction: "TALENT_RATES_PRODUCER",
          },
          _avg: { score: true },
          _count: true,
        });
        await tx.producerProfile.update({
          where: { id: data.producerId },
          data: { ratingAvg: agg._avg.score, ratingCount: agg._count },
        });
      }

      return rating;
    });
  }
}
