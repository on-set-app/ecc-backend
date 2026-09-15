import type { Rating } from "@prisma/client";

import type { RatingDirection, RatingView } from "@shared";

export function toRatingView(rating: Rating): RatingView {
  return {
    id: rating.id,
    bookingId: rating.bookingId,
    direction: rating.direction as RatingDirection,
    score: rating.score,
    comment: rating.comment ?? null,
    createdAt: rating.createdAt.toISOString(),
  };
}
