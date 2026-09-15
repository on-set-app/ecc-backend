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
  CreateTapeRequestInput as CreateTapeRequestInputSchema,
  DeclineTapeInput as DeclineTapeInputSchema,
  ListTapeRequestsQuery as ListTapeRequestsQuerySchema,
  SubmitTapeInput as SubmitTapeInputSchema,
  type CreateTapeRequestInput,
  type DeclineTapeInput,
  type ListTapeRequestsQuery,
  type SubmitTapeInput,
  type TapeRequestListResult,
  type TapeRequestView,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { TapeService } from "./tape.service";

// =============================================================================
// TapeController — self-tape request routes.
//   POST /v1/applications/:id/tape-requests (PRODUCER) request a tape
//   GET  /v1/applications/:id/tape-requests (both)     history for one application
//   GET  /v1/tape-requests/me               (TALENT)   open requests inbox
//   POST /v1/tape-requests/:id/submit       (TALENT)   attach uploaded tape
//   POST /v1/tape-requests/:id/decline      (TALENT)   opt out (optional reason)
//   POST /v1/tape-requests/:id/cancel       (PRODUCER) withdraw the request
//   POST /v1/tape-requests/:id/watched      (PRODUCER) first-playback receipt
// =============================================================================
@RoleScope("AUTH")
@Controller({ version: "1" })
export class TapeController {
  constructor(private readonly tapes: TapeService) {}

  @Post("applications/:id/tape-requests")
  @Roles("PRODUCER")
  @HttpCode(201)
  create(
    @CurrentUser() user: AuthUser,
    @Param("id") applicationId: string,
    @Body(new ZodValidationPipe(CreateTapeRequestInputSchema))
    body: CreateTapeRequestInput,
  ): Promise<TapeRequestView> {
    return this.tapes.create(user.userId, applicationId, body);
  }

  @Get("applications/:id/tape-requests")
  @Roles("TALENT", "PRODUCER")
  listForApplication(
    @CurrentUser() user: AuthUser,
    @Param("id") applicationId: string,
  ): Promise<TapeRequestView[]> {
    return this.tapes.listForApplication(user.userId, applicationId);
  }

  @Get("tape-requests/me")
  @Roles("TALENT")
  listMine(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListTapeRequestsQuerySchema))
    query: ListTapeRequestsQuery,
  ): Promise<TapeRequestListResult> {
    return this.tapes.listMine(user.userId, query);
  }

  @Post("tape-requests/:id/submit")
  @Roles("TALENT")
  submit(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(SubmitTapeInputSchema))
    body: SubmitTapeInput,
  ): Promise<TapeRequestView> {
    return this.tapes.submit(user.userId, id, body);
  }

  @Post("tape-requests/:id/decline")
  @Roles("TALENT")
  decline(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodValidationPipe(DeclineTapeInputSchema))
    body: DeclineTapeInput,
  ): Promise<TapeRequestView> {
    return this.tapes.decline(user.userId, id, body);
  }

  @Post("tape-requests/:id/cancel")
  @Roles("PRODUCER")
  cancel(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<TapeRequestView> {
    return this.tapes.cancel(user.userId, id);
  }

  /**
   * ON-SET Phase 5: first-playback receipt. Idempotent and write-once, so
   * the client may fire it on every play without guarding.
   */
  @Post("tape-requests/:id/watched")
  @Roles("PRODUCER")
  @HttpCode(204)
  watched(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<void> {
    return this.tapes.markWatched(user.userId, id);
  }
}
