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
  ConfirmAttendanceInput as ConfirmAttendanceInputSchema,
  CreatePaidAttestationInput as CreatePaidAttestationInputSchema,
  DeclineBookingInput as DeclineBookingInputSchema,
  ListBookingsForTalentQuery as ListBookingsForTalentQuerySchema,
  TalentCompleteBookingInput as TalentCompleteBookingInputSchema,
  type AcceptBookingInput,
  type BookingListResult,
  type BookingView,
  type ConfirmAttendanceInput,
  type CreatePaidAttestationInput,
  type DeclineBookingInput,
  type ListBookingsForTalentQuery,
  type TalentCompleteBookingInput,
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
//   POST  /v1/bookings/me/:id/confirm-attendance — UX B8: attendance stamp
//   POST  /v1/bookings/me/:id/complete      — UX B8: the talent's "shoot done"
//
// `accept`/`decline` are NOT scoped under `/me` because the booking id is
// globally unique and the talent ownership check happens server-side. This
// matches the application module's `POST /applications/:id/withdraw`. The
// two UX B8 routes are under `/me`: `POST /v1/bookings/:id/complete` is the
// producer's (BookingProducerController), and one path cannot serve both.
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
   * UX phase B8 — the booked talent confirms attendance on an ACCEPTED
   * booking. Idempotent: a repeat keeps the first time.
   */
  @Post("bookings/me/:id/confirm-attendance")
  @HttpCode(200)
  async confirmAttendance(
    @CurrentUser() user: AuthUser,
    @Param("id") bookingId: string,
    @Body(new ZodValidationPipe(ConfirmAttendanceInputSchema))
    _body: ConfirmAttendanceInput,
  ): Promise<BookingView> {
    return this.bookings.confirmAttendance(user.userId, bookingId);
  }

  /**
   * UX phase B8 — the talent's side of "the shoot is done" on an ACCEPTED
   * booking whose shoot is over. Records talentCompletedAt only; the status
   * stays the producer's. Idempotent: a repeat keeps the first time.
   */
  @Post("bookings/me/:id/complete")
  @HttpCode(200)
  async completeAsTalent(
    @CurrentUser() user: AuthUser,
    @Param("id") bookingId: string,
    @Body(new ZodValidationPipe(TalentCompleteBookingInputSchema))
    _body: TalentCompleteBookingInput,
  ): Promise<BookingView> {
    return this.bookings.completeAsTalent(user.userId, bookingId);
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
