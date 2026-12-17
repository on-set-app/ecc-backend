import { Body, Controller, Get, Param, Patch, Post, Put } from "@nestjs/common";

import {
  CreateProjectTypeGroupInput as CreateProjectTypeGroupInputSchema,
  CreateProjectTypeInput as CreateProjectTypeInputSchema,
  ReorderProjectTypeTaxonomyInput as ReorderProjectTypeTaxonomyInputSchema,
  UpdateProjectTypeGroupInput as UpdateProjectTypeGroupInputSchema,
  UpdateProjectTypeInput as UpdateProjectTypeInputSchema,
  type CreateProjectTypeGroupInput,
  type CreateProjectTypeInput,
  type ProjectTypeTaxonomyView,
  type ProjectTypeUsageResponse,
  type ReorderProjectTypeTaxonomyInput,
  type UpdateProjectTypeGroupInput,
  type UpdateProjectTypeInput,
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
import { ProjectTypeTaxonomyService } from "../../project-type-taxonomy/project-type-taxonomy.service";

import {
  PROJECT_TYPE_AUDIT_ACTIONS as ACTIONS,
  type ProjectTypeAuditAction,
  type ProjectTypeChange,
} from "./project-type.change";
import { ProjectTypeAdminService } from "./project-type-admin.service";
import { ProjectTypeGroupAdminService } from "./project-type-group-admin.service";

// =============================================================================
// AdminProjectTypesController — the project type list, managed from the
// back-office (round 4 set 3, contract §3.2). Route table and errors: the
// contract in src/shared/taxonomy/project-types.ts. Every mutation runs in
// one transaction that bumps the revision, writes an audit row (before /
// after) and answers with the fresh full list. No DELETE: archive instead.
// =============================================================================
@RoleScope("ADMIN")
@Controller({ path: "admin/project-types", version: "1" })
@Roles("ADMIN")
export class AdminProjectTypesController {
  constructor(
    private readonly taxonomy: ProjectTypeTaxonomyService,
    private readonly groups: ProjectTypeGroupAdminService,
    private readonly types: ProjectTypeAdminService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  read(): Promise<ProjectTypeTaxonomyView> {
    return this.taxonomy.view();
  }

  @Get("usage")
  usage(): Promise<ProjectTypeUsageResponse> {
    return this.types.usage();
  }

  // --- Groups ---------------------------------------------------------------

  @Post("groups")
  async createGroup(
    @Body(new ZodValidationPipe(CreateProjectTypeGroupInputSchema))
    body: CreateProjectTypeGroupInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ProjectTypeTaxonomyView> {
    const change = await this.groups.create(body);
    return this.record(ACTIONS.GROUP_CREATE, change, admin, ctx);
  }

  @Patch("groups/:groupId")
  async updateGroup(
    @Param("groupId") groupId: string,
    @Body(new ZodValidationPipe(UpdateProjectTypeGroupInputSchema))
    body: UpdateProjectTypeGroupInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ProjectTypeTaxonomyView> {
    const change = await this.groups.update(groupId, body);
    return this.record(ACTIONS.GROUP_UPDATE, change, admin, ctx);
  }

  @Put("groups-order")
  async reorderGroups(
    @Body(new ZodValidationPipe(ReorderProjectTypeTaxonomyInputSchema))
    body: ReorderProjectTypeTaxonomyInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ProjectTypeTaxonomyView> {
    const change = await this.groups.reorder(body);
    return this.record(ACTIONS.GROUPS_REORDER, change, admin, ctx);
  }

  // --- Types ----------------------------------------------------------------

  @Post("groups/:groupId/types")
  async createType(
    @Param("groupId") groupId: string,
    @Body(new ZodValidationPipe(CreateProjectTypeInputSchema))
    body: CreateProjectTypeInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ProjectTypeTaxonomyView> {
    const change = await this.types.create(groupId, body);
    return this.record(ACTIONS.TYPE_CREATE, change, admin, ctx);
  }

  @Patch("types/:typeId")
  async updateType(
    @Param("typeId") typeId: string,
    @Body(new ZodValidationPipe(UpdateProjectTypeInputSchema))
    body: UpdateProjectTypeInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ProjectTypeTaxonomyView> {
    const change = await this.types.update(typeId, body);
    return this.record(ACTIONS.TYPE_UPDATE, change, admin, ctx);
  }

  @Put("groups/:groupId/types-order")
  async reorderTypes(
    @Param("groupId") groupId: string,
    @Body(new ZodValidationPipe(ReorderProjectTypeTaxonomyInputSchema))
    body: ReorderProjectTypeTaxonomyInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ProjectTypeTaxonomyView> {
    const change = await this.types.reorder(groupId, body);
    return this.record(ACTIONS.TYPES_REORDER, change, admin, ctx);
  }

  /** Audit after the commit (best-effort, like every admin action). */
  private async record(
    action: ProjectTypeAuditAction,
    change: ProjectTypeChange,
    admin: AuthUser,
    ctx: AuditRequestContext,
  ): Promise<ProjectTypeTaxonomyView> {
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
