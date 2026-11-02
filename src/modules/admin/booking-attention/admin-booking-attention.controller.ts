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
  BookingAttentionListQuery as BookingAttentionListQuerySchema,
  ResolveBookingAttentionInput as ResolveBookingAttentionInputSchema,
  type BookingAttentionList,
  type BookingAttentionListQuery,
  type BookingAttentionRow,
  type ResolveBookingAttentionInput,
} from "@shared";

import { AuditCtx } from "../../../common/decorators/audit-context.decorator";
import {
  CurrentUser,
  type AuthUser,
} from "../../../common/decorators/current-user.decorator";
import { RoleScope } from "../../../common/decorators/role-scope.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../../common/pipes/zod-validation.pipe";
import {
  AuditService,
  type AuditRequestContext,
} from "../../../infra/audit/audit.service";

import { AdminBookingAttentionService } from "./admin-booking-attention.service";

export const BOOKING_ATTENTION_AUDIT_ACTION = "admin.booking_attention_resolve";

// GET  /v1/admin/booking-attention[?state=open|resolved&page=&pageSize=]
// POST /v1/admin/booking-attention/:id/resolve   { note? }  — 409 if already
@RoleScope("ADMIN")
@Controller({ path: "admin/booking-attention", version: "1" })
@Roles("ADMIN")
export class AdminBookingAttentionController {
  constructor(
    private readonly attention: AdminBookingAttentionService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  list(
    @Query(new ZodValidationPipe(BookingAttentionListQuerySchema))
    query: BookingAttentionListQuery,
  ): Promise<BookingAttentionList> {
    return this.attention.list(query);
  }

  @Post(":id/resolve")
  @HttpCode(200)
  async resolve(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(ResolveBookingAttentionInputSchema))
    body: ResolveBookingAttentionInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<BookingAttentionRow> {
    const row = await this.attention.resolve(id, admin.userId);
    await this.audit.log(
      admin.userId,
      BOOKING_ATTENTION_AUDIT_ACTION,
      "booking",
      row.booking.id,
      { attentionId: id, note: body.note ?? null },
      ctx,
    );
    return row;
  }
}
