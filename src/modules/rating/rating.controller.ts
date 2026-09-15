import { Body, Controller, Get, HttpCode, Param, Post } from "@nestjs/common";

import {
  CreateRatingInput as CreateRatingInputSchema,
  type BookingRatingsView,
  type CreateRatingInput,
  type RatingView,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { RatingService } from "./rating.service";

// =============================================================================
// RatingController — per-booking rating submission + double-blind read.
// -----------------------------------------------------------------------------
// Both TALENT and PRODUCER rate through the same routes; the service
// resolves the caller's side from the booking's participants (a caller
// who is neither gets a 404, never a 403 — no existence leak).
// =============================================================================
@RoleScope("AUTH")
@Controller({ path: "bookings/:bookingId", version: "1" })
@Roles("TALENT", "PRODUCER")
export class RatingController {
  constructor(private readonly ratings: RatingService) {}

  @Post("rating")
  @HttpCode(201)
  submit(
    @CurrentUser() user: AuthUser,
    @Param("bookingId") bookingId: string,
    @Body(new ZodValidationPipe(CreateRatingInputSchema))
    body: CreateRatingInput,
  ): Promise<RatingView> {
    return this.ratings.submit(user.userId, bookingId, body);
  }

  @Get("ratings")
  forBooking(
    @CurrentUser() user: AuthUser,
    @Param("bookingId") bookingId: string,
  ): Promise<BookingRatingsView> {
    return this.ratings.forBooking(user.userId, bookingId);
  }
}
