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
  AdminSupportRequestListQuery as AdminSupportRequestListQuerySchema,
  ResolveSupportRequestInput as ResolveSupportRequestInputSchema,
  type AdminSupportRequestListQuery,
  type AdminSupportRequestListResult,
  type AdminSupportRequestView,
  type ResolveSupportRequestInput,
} from "@shared";

import { AuditCtx } from "../../common/decorators/audit-context.decorator";
import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import {
  AuditService,
  type AuditRequestContext,
} from "../../infra/audit/audit.service";

import {
  SUPPORT_AUDIT_ACTIONS,
  SUPPORT_REQUEST_AUDIT_SUBJECT,
} from "./support.constants";
import { SupportService } from "./support.service";

// =============================================================================
// SupportAdminController — UX phase B8, the back office's support inbox.
// -----------------------------------------------------------------------------
//   GET  /v1/admin/support-requests[?status=OPEN|RESOLVED&cursor=&limit=]
//   GET  /v1/admin/support-requests/:id
//   POST /v1/admin/support-requests/:id/resolve   { note? }
// ADMIN only. Separate from the reports queue: a support request is not a
// report against anyone. Resolve is idempotent; the AuditLog row is written
// by the call that resolved it (like report resolution), not by repeats.
// =============================================================================
@RoleScope("ADMIN")
@Controller({ path: "admin/support-requests", version: "1" })
@Roles("ADMIN")
export class SupportAdminController {
  constructor(
    private readonly support: SupportService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  list(
    @Query(new ZodValidationPipe(AdminSupportRequestListQuerySchema))
    query: AdminSupportRequestListQuery,
  ): Promise<AdminSupportRequestListResult> {
    return this.support.listForAdmin(query);
  }

  @Get(":id")
  get(@Param("id") id: string): Promise<AdminSupportRequestView> {
    return this.support.getForAdmin(id);
  }

  @Post(":id/resolve")
  @HttpCode(200)
  async resolve(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(ResolveSupportRequestInputSchema))
    body: ResolveSupportRequestInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<AdminSupportRequestView> {
    const { view, changed } = await this.support.resolve(
      id,
      admin.userId,
      body,
    );
    if (changed) {
      await this.audit.log(
        admin.userId,
        SUPPORT_AUDIT_ACTIONS.RESOLVE,
        SUPPORT_REQUEST_AUDIT_SUBJECT,
        id,
        { note: body.note ?? null },
        ctx,
      );
    }
    return view;
  }
}
