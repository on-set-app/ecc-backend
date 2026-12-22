import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";

import {
  CancelBookingInput as CancelBookingInputSchema,
  CompleteBookingInput as CompleteBookingInputSchema,
  IssueBookingInput as IssueBookingInputSchema,
  ListBookingsForProducerQuery as ListBookingsForProducerQuerySchema,
  UpdateShootPlanInput as UpdateShootPlanInputSchema,
  type BookingListResult,
  type BookingView,
  type CancelBookingInput,
  type CompleteBookingInput,
  type IssueBookingInput,
  type ListBookingsForProducerQuery,
  type UpdateShootPlanInput,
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
// BookingProducerController — producer surface (Sprint 5).
// -----------------------------------------------------------------------------
//   POST  /v1/applications/:id/book          — issue booking from shortlisted app
//   GET   /v1/bookings                       — producer's bookings list (folder)
//   GET   /v1/bookings/:id                   — single booking detail (producer)
//   POST  /v1/bookings/:id/cancel            — producer cancels (ISSUED|ACCEPTED)
//   PATCH /v1/bookings/:id/shoot-plan        — call time, prep notes (ACCEPTED)
//   POST  /v1/bookings/:id/complete          — mark complete after shoot
//
// Talent-side endpoints (accept/decline/list) live on BookingController.
// Splitting by actor mirrors the Application module's split — keeps the
// `@Roles` scoping rule clean per-controller and avoids per-method guards.
// =============================================================================

@RoleScope("PRODUCER")
@Controller({ version: "1" })
@Roles("PRODUCER")
export class BookingProducerController {
  constructor(private readonly bookings: BookingService) {}

  @Post("applications/:id/book")
  async issue(
    @CurrentUser() user: AuthUser,
    @Param("id") applicationId: string,
    @Body(new ZodValidationPipe(IssueBookingInputSchema))
    body: IssueBookingInput,
  ): Promise<BookingView> {
    return this.bookings.issue(user.userId, applicationId, body);
  }

  @Get("bookings")
  async list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListBookingsForProducerQuerySchema))
    query: ListBookingsForProducerQuery,
  ): Promise<BookingListResult> {
    return this.bookings.listForProducer(user.userId, query);
  }

  @Get("bookings/:id")
  async getOne(
    @CurrentUser() user: AuthUser,
    @Param("id") bookingId: string,
  ): Promise<BookingView> {
    return this.bookings.getOneForProducer(user.userId, bookingId);
  }

  @Post("bookings/:id/cancel")
  @HttpCode(200)
  async cancel(
    @CurrentUser() user: AuthUser,
    @Param("id") bookingId: string,
    @Body(new ZodValidationPipe(CancelBookingInputSchema))
    body: CancelBookingInput,
  ): Promise<BookingView> {
    return this.bookings.cancel(user.userId, bookingId, body);
  }

  @Patch("bookings/:id/shoot-plan")
  async updateShootPlan(
    @CurrentUser() user: AuthUser,
    @Param("id") bookingId: string,
    @Body(new ZodValidationPipe(UpdateShootPlanInputSchema))
    body: UpdateShootPlanInput,
  ): Promise<BookingView> {
    return this.bookings.updateShootPlan(user.userId, bookingId, body);
  }

  @Post("bookings/:id/complete")
  @HttpCode(200)
  async complete(
    @CurrentUser() user: AuthUser,
    @Param("id") bookingId: string,
    @Body(new ZodValidationPipe(CompleteBookingInputSchema))
    body: CompleteBookingInput,
  ): Promise<BookingView> {
    return this.bookings.complete(user.userId, bookingId, body);
  }
}
