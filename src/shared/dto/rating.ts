import { z } from "zod";
import { RatingDirectionValues } from "../enums";

// =============================================================================
// Rating DTOs — Sprint 10 (marketplace trust).
// -----------------------------------------------------------------------------
// One rating per booking per direction (unique in the DB). Ratings can
// only be submitted on COMPLETED bookings by one of the two participants.
// Reads are double-blind: you see the counterparty's rating only after
// submitting your own, preventing retaliatory scoring.
// =============================================================================

export const RATING_MIN_SCORE = 1;
export const RATING_MAX_SCORE = 5;
export const RATING_COMMENT_MAX_LENGTH = 500;

export const CreateRatingInput = z.object({
  score: z.number().int().min(RATING_MIN_SCORE).max(RATING_MAX_SCORE),
  comment: z.string().trim().min(1).max(RATING_COMMENT_MAX_LENGTH).optional(),
});
export type CreateRatingInput = z.infer<typeof CreateRatingInput>;

export const RatingView = z.object({
  id: z.string(),
  bookingId: z.string(),
  direction: z.enum(RatingDirectionValues),
  score: z.number().int(),
  comment: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type RatingView = z.infer<typeof RatingView>;

// Per-booking read model. `counterparty` stays null until the caller has
// submitted their own rating (double-blind); `counterpartySubmitted`
// still lets the UI say "rate them to reveal their review".
export const BookingRatingsView = z.object({
  mine: RatingView.nullable(),
  counterparty: RatingView.nullable(),
  counterpartySubmitted: z.boolean(),
});
export type BookingRatingsView = z.infer<typeof BookingRatingsView>;
