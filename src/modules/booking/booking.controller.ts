import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from "@nestjs/common";

import {
  AcceptBookingInput as AcceptBookingInputSchema,
  CreatePaidAttestationInput as CreatePaidAttestationInputSchema,
  DeclineBookingInput as DeclineBookingInputSchema,
  ListBookingsForTalentQuery as ListBookingsForTalentQuerySchema,
  type AcceptBookingInput,
  type BookingListResult,
  type BookingView,
  type CreatePaidAttestationInput,
  type DeclineBookingInput,
  type ListBookingsForTalentQuery,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { BookingService } from "./booking.service";

// =============================================================================
// BookingController — talent-facing booking surface (Sprint 5).
// -----------------------------------------------------------------------------
//   GET   /v1/bookings/me                   — talent's bookings list (folder)
//   GET   /v1/bookings/me/:id               — single booking detail (talent)
//   POST  /v1/bookings/:id/accept           — accept the offer (ISSUED → ACCEPTED)
//   POST  /v1/bookings/:id/decline          — decline (ISSUED → DECLINED)
//
// `accept`/`decline` are NOT scoped under `/me` because the booking id is
// globally unique and the talent ownership check happens server-side. This
// matches the application module's `POST /applications/:id/withdraw`.
// =============================================================================

@RoleScope("TALENT")
@Controller({ version: "1" })
@Roles("TALENT")
export class BookingController {
  constructor(private readonly bookings: BookingService) {}

  @Get("bookings/me")
  async listMine(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListBookingsForTalentQuerySchema))
    query: ListBookingsForTalentQuery,
  ): Promise<BookingListResult> {
    return this.bookings.listForTalent(user.userId, query);
  }

  @Get("bookings/me/:id")
  async getOne(
    @CurrentUser() user: AuthUser,
    @Param("id") bookingId: string,
  ): Promise<BookingView> {
    return this.bookings.getOneForTalent(user.userId, bookingId);
  }

  @Post("bookings/:id/accept")
  @HttpCode(200)
  async accept(
    @CurrentUser() user: AuthUser,
    @Param("id") bookingId: string,
    @Body(new ZodValidationPipe(AcceptBookingInputSchema))
    _body: AcceptBookingInput,
  ): Promise<BookingView> {
    return this.bookings.accept(user.userId, bookingId);
  }

  @Post("bookings/:id/decline")
  @HttpCode(200)
  async decline(
    @CurrentUser() user: AuthUser,
    @Param("id") bookingId: string,
    @Body(new ZodValidationPipe(DeclineBookingInputSchema))
    body: DeclineBookingInput,
  ): Promise<BookingView> {
    return this.bookings.decline(user.userId, bookingId, body);
  }

  /**
   * ON-SET Phase 6 — "were you paid on time?". Talent-only, write-once, and
   * only on a COMPLETED booking whose agreed pay status was PAID.
   */
  @Post("bookings/:id/paid-attestation")
  @HttpCode(200)
  async attestPayment(
    @CurrentUser() user: AuthUser,
    @Param("id") bookingId: string,
    @Body(new ZodValidationPipe(CreatePaidAttestationInputSchema))
    body: CreatePaidAttestationInput,
  ): Promise<BookingView> {
    return this.bookings.attestPayment(user.userId, bookingId, body);
  }
}
