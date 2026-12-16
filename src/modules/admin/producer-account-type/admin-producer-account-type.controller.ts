import { Body, Controller, Get, Param, Patch, Post, Put } from "@nestjs/common";

import {
  CreateProducerAccountTypeInput as CreateProducerAccountTypeInputSchema,
  ReorderProducerAccountTypesInput as ReorderProducerAccountTypesInputSchema,
  UpdateProducerAccountTypeInput as UpdateProducerAccountTypeInputSchema,
  type CreateProducerAccountTypeInput,
  type ProducerAccountTypeTaxonomyView,
  type ProducerAccountTypeUsageResponse,
  type ReorderProducerAccountTypesInput,
  type UpdateProducerAccountTypeInput,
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
import { ProducerAccountTypeService } from "../../producer-account-type/producer-account-type.service";

import {
  PRODUCER_ACCOUNT_TYPE_AUDIT_ACTIONS as ACTIONS,
  type ProducerAccountTypeAuditAction,
  type ProducerAccountTypeChange,
} from "./producer-account-type.change";
import { ProducerAccountTypeAdminService } from "./producer-account-type-admin.service";

// =============================================================================
// AdminProducerAccountTypeController — the producer account types, managed
// from the back-office (round 4 set 3). Route table and errors: the contract
// in src/shared/taxonomy/producer-account-types.ts. Every mutation runs in one
// transaction that bumps the revision, writes an audit row (before / after),
// and answers with the fresh full list. A no-op (same labels, archived state
// or order) bumps nothing and writes no audit row.
// =============================================================================
@RoleScope("ADMIN")
@Controller({ path: "admin/producer-account-types", version: "1" })
@Roles("ADMIN")
export class AdminProducerAccountTypeController {
  constructor(
    private readonly accountTypes: ProducerAccountTypeService,
    private readonly admin: ProducerAccountTypeAdminService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  read(): Promise<ProducerAccountTypeTaxonomyView> {
    return this.accountTypes.view();
  }

  @Get("usage")
  usage(): Promise<ProducerAccountTypeUsageResponse> {
    return this.admin.usage();
  }

  @Post("types")
  async create(
    @Body(new ZodValidationPipe(CreateProducerAccountTypeInputSchema))
    body: CreateProducerAccountTypeInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ProducerAccountTypeTaxonomyView> {
    const change = await this.admin.create(body);
    return this.record(ACTIONS.TYPE_CREATE, change, admin, ctx);
  }

  @Patch("types/:typeId")
  async update(
    @Param("typeId") typeId: string,
    @Body(new ZodValidationPipe(UpdateProducerAccountTypeInputSchema))
    body: UpdateProducerAccountTypeInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ProducerAccountTypeTaxonomyView> {
    const change = await this.admin.update(typeId, body);
    return this.record(ACTIONS.TYPE_UPDATE, change, admin, ctx);
  }

  @Put("groups/:group/types-order")
  async reorder(
    @Param("group") group: string,
    @Body(new ZodValidationPipe(ReorderProducerAccountTypesInputSchema))
    body: ReorderProducerAccountTypesInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ProducerAccountTypeTaxonomyView> {
    const change = await this.admin.reorder(group, body);
    return this.record(ACTIONS.TYPES_REORDER, change, admin, ctx);
  }

  /**
   * Audit after the commit (best-effort, like every admin action). A no-op
   * (same labels, archived state or order) changed nothing: no audit row.
   */
  private async record(
    action: ProducerAccountTypeAuditAction,
    change: ProducerAccountTypeChange,
    admin: AuthUser,
    ctx: AuditRequestContext,
  ): Promise<ProducerAccountTypeTaxonomyView> {
    if (!change.changed) return change.taxonomy;
    await this.audit.log(
      admin.userId,
      action,
      change.subjectType,
      change.subjectId,
      { ...change.params },
      ctx,
    );
    return change.taxonomy;
  }
}
