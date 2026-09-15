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
  AdminResolveSubjectQuery as AdminResolveSubjectQuerySchema,
  AdminUserListQuery as AdminUserListQuerySchema,
  SuspendUserInput as SuspendUserInputSchema,
  UnsuspendUserInput as UnsuspendUserInputSchema,
  type AdminResolveSubjectQuery,
  type AdminUserDetail,
  type AdminUserList,
  type AdminUserListQuery,
  type AdminUserSummary,
  type SuspendUserInput,
  type UnsuspendUserInput,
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

import { AdminUsersService } from "./admin-users.service";

// =============================================================================
// AdminUsersController — user lookup (MVP M6). Read-only.
//
//   GET /v1/admin/users               paged list; ?q= narrows by phone / email / name / company / id, ?role= filters
//   GET /v1/admin/users/resolve       report subject → person
//   GET /v1/admin/users/:id           one page per person (audited: PII read)
//   POST /v1/admin/users/:id/suspend   reason required; refuses admins (audited)
//   POST /v1/admin/users/:id/unsuspend optional note (audited)
//   POST /v1/admin/users/:id/restore   undo a self-delete within the window (audited)
// =============================================================================
@RoleScope("ADMIN")
@Controller({ path: "admin/users", version: "1" })
@Roles("ADMIN")
export class AdminUsersController {
  constructor(
    private readonly users: AdminUsersService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(AdminUserListQuerySchema))
    query: AdminUserListQuery,
  ): Promise<AdminUserList> {
    return this.users.list(query);
  }

  @Get("resolve")
  async resolve(
    @Query(new ZodValidationPipe(AdminResolveSubjectQuerySchema))
    query: AdminResolveSubjectQuery,
  ): Promise<AdminUserSummary> {
    return this.users.resolveSubject(query);
  }

  @Get(":id")
  async detail(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<AdminUserDetail> {
    const detail = await this.users.getDetail(id);
    await this.audit.log(
      admin.userId,
      "admin.user_viewed",
      "user",
      id,
      undefined,
      ctx,
    );
    return detail;
  }

  @Post(":id/suspend")
  @HttpCode(200)
  async suspend(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(SuspendUserInputSchema)) body: SuspendUserInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<AdminUserSummary> {
    const summary = await this.users.suspend(id, admin.userId, body);
    await this.audit.log(
      admin.userId,
      "admin.user_suspend",
      "user",
      id,
      { reason: body.reason },
      ctx,
    );
    return summary;
  }

  @Post(":id/unsuspend")
  @HttpCode(200)
  async unsuspend(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(UnsuspendUserInputSchema))
    body: UnsuspendUserInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<AdminUserSummary> {
    const summary = await this.users.unsuspend(id);
    await this.audit.log(
      admin.userId,
      "admin.user_unsuspend",
      "user",
      id,
      { note: body.note ?? null },
      ctx,
    );
    return summary;
  }

  @Post(":id/restore")
  @HttpCode(200)
  async restore(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<AdminUserSummary> {
    const summary = await this.users.restore(id);
    await this.audit.log(
      admin.userId,
      "admin.user_restore",
      "user",
      id,
      undefined,
      ctx,
    );
    return summary;
  }
}
