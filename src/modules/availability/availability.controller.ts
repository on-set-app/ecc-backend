import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Put,
  Query,
} from "@nestjs/common";

import {
  ListUnavailableDaysQuery as ListUnavailableDaysQuerySchema,
  MutateUnavailableDaysInput as MutateUnavailableDaysInputSchema,
  type ListUnavailableDaysQuery,
  type MutateUnavailableDaysInput,
  type UnavailableDaysResult,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { AvailabilityService } from "./availability.service";

// =============================================================================
// AvailabilityController — the talent's own calendar (ON-SET Phase 8).
// -----------------------------------------------------------------------------
// Scoped to `me` throughout: there is no route here that reads or writes
// another talent's calendar. Producers learn a talent is busy through the
// applicant list's derived flag, never by querying their days.
//
// PUT rather than POST for the block route because the operation is
// idempotent — sending the same days twice leaves the same state.
// =============================================================================
@RoleScope("TALENT")
@Controller({ path: "talents/me/unavailable-days", version: "1" })
@Roles("TALENT")
export class AvailabilityController {
  constructor(private readonly availability: AvailabilityService) {}

  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListUnavailableDaysQuerySchema))
    query: ListUnavailableDaysQuery,
  ): Promise<UnavailableDaysResult> {
    return this.availability.listDays(user.userId, query.from, query.to);
  }

  @Put()
  async block(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(MutateUnavailableDaysInputSchema))
    body: MutateUnavailableDaysInput,
  ): Promise<UnavailableDaysResult> {
    return this.availability.blockDays(user.userId, body);
  }

  /**
   * DELETE with a body. Unusual, but the alternative is a query string
   * carrying up to sixty dates — long enough to hit proxy URL limits and to
   * end up in access logs. The body is the same shape as the block route's,
   * which is what makes the pair obviously symmetrical at the call site.
   *
   * 200 rather than 204: the response echoes which days were unblocked, and
   * the client reconciles its optimistic state against it.
   */
  @Delete()
  @HttpCode(200)
  async unblock(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(MutateUnavailableDaysInputSchema))
    body: MutateUnavailableDaysInput,
  ): Promise<UnavailableDaysResult> {
    return this.availability.unblockDays(user.userId, body);
  }
}
