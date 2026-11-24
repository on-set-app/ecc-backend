import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
} from "@nestjs/common";

import {
  CreateSkillGroupInput as CreateSkillGroupInputSchema,
  CreateSkillInput as CreateSkillInputSchema,
  CreateSkillSectionInput as CreateSkillSectionInputSchema,
  ReorderSkillTaxonomyInput as ReorderSkillTaxonomyInputSchema,
  UpdateSkillGroupInput as UpdateSkillGroupInputSchema,
  UpdateSkillInput as UpdateSkillInputSchema,
  UpdateSkillSectionInput as UpdateSkillSectionInputSchema,
  type CreateSkillGroupInput,
  type CreateSkillInput,
  type CreateSkillSectionInput,
  type ReorderSkillTaxonomyInput,
  type SkillTaxonomyView,
  type SkillUsageResponse,
  type UpdateSkillGroupInput,
  type UpdateSkillInput,
  type UpdateSkillSectionInput,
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
import { SkillTaxonomyService } from "../../skill-taxonomy/skill-taxonomy.service";

import { SkillAdminService } from "./skill-admin.service";
import { SkillGroupAdminService } from "./skill-group-admin.service";
import { SkillSectionAdminService } from "./skill-section-admin.service";
import {
  SKILL_TAXONOMY_AUDIT_ACTIONS as ACTIONS,
  type SkillTaxonomyAuditAction,
  type SkillTaxonomyChange,
} from "./skill-taxonomy.change";

// =============================================================================
// AdminSkillTaxonomyController — the skills taxonomy, fully managed from the
// back-office (round 3, decision 4). Route table and errors: the contract in
// src/shared/taxonomy/skill-taxonomy.ts. Every mutation runs in one
// transaction that bumps the revision, writes an audit row (before / after),
// and answers with the fresh full taxonomy.
// =============================================================================
@RoleScope("ADMIN")
@Controller({ path: "admin/skill-taxonomy", version: "1" })
@Roles("ADMIN")
export class AdminSkillTaxonomyController {
  constructor(
    private readonly taxonomy: SkillTaxonomyService,
    private readonly groups: SkillGroupAdminService,
    private readonly sections: SkillSectionAdminService,
    private readonly skills: SkillAdminService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  read(): Promise<SkillTaxonomyView> {
    return this.taxonomy.view();
  }

  @Get("usage")
  usage(): Promise<SkillUsageResponse> {
    return this.skills.usage();
  }

  // --- Groups ---------------------------------------------------------------

  @Post("groups")
  async createGroup(
    @Body(new ZodValidationPipe(CreateSkillGroupInputSchema))
    body: CreateSkillGroupInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.groups.create(body);
    return this.record(ACTIONS.GROUP_CREATE, change, admin, ctx);
  }

  @Patch("groups/:groupId")
  async updateGroup(
    @Param("groupId") groupId: string,
    @Body(new ZodValidationPipe(UpdateSkillGroupInputSchema))
    body: UpdateSkillGroupInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.groups.update(groupId, body);
    return this.record(ACTIONS.GROUP_UPDATE, change, admin, ctx);
  }

  @Delete("groups/:groupId")
  @HttpCode(200)
  async deleteGroup(
    @Param("groupId") groupId: string,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.groups.remove(groupId);
    return this.record(ACTIONS.GROUP_DELETE, change, admin, ctx);
  }

  @Put("groups-order")
  async reorderGroups(
    @Body(new ZodValidationPipe(ReorderSkillTaxonomyInputSchema))
    body: ReorderSkillTaxonomyInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.groups.reorder(body);
    return this.record(ACTIONS.GROUPS_REORDER, change, admin, ctx);
  }

  // --- Sections -------------------------------------------------------------

  @Post("groups/:groupId/sections")
  async createSection(
    @Param("groupId") groupId: string,
    @Body(new ZodValidationPipe(CreateSkillSectionInputSchema))
    body: CreateSkillSectionInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.sections.create(groupId, body);
    return this.record(ACTIONS.SECTION_CREATE, change, admin, ctx);
  }

  @Patch("sections/:sectionId")
  async updateSection(
    @Param("sectionId") sectionId: string,
    @Body(new ZodValidationPipe(UpdateSkillSectionInputSchema))
    body: UpdateSkillSectionInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.sections.update(sectionId, body);
    return this.record(ACTIONS.SECTION_UPDATE, change, admin, ctx);
  }

  @Delete("sections/:sectionId")
  @HttpCode(200)
  async deleteSection(
    @Param("sectionId") sectionId: string,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.sections.remove(sectionId);
    return this.record(ACTIONS.SECTION_DELETE, change, admin, ctx);
  }

  @Put("groups/:groupId/sections-order")
  async reorderSections(
    @Param("groupId") groupId: string,
    @Body(new ZodValidationPipe(ReorderSkillTaxonomyInputSchema))
    body: ReorderSkillTaxonomyInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.sections.reorder(groupId, body);
    return this.record(ACTIONS.SECTIONS_REORDER, change, admin, ctx);
  }

  // --- Skills ---------------------------------------------------------------

  @Post("sections/:sectionId/skills")
  async createSkill(
    @Param("sectionId") sectionId: string,
    @Body(new ZodValidationPipe(CreateSkillInputSchema)) body: CreateSkillInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.skills.create(sectionId, body);
    return this.record(ACTIONS.SKILL_CREATE, change, admin, ctx);
  }

  @Patch("skills/:skillId")
  async updateSkill(
    @Param("skillId") skillId: string,
    @Body(new ZodValidationPipe(UpdateSkillInputSchema)) body: UpdateSkillInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.skills.update(skillId, body);
    return this.record(ACTIONS.SKILL_UPDATE, change, admin, ctx);
  }

  @Delete("skills/:skillId")
  @HttpCode(200)
  async deleteSkill(
    @Param("skillId") skillId: string,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.skills.remove(skillId);
    return this.record(ACTIONS.SKILL_DELETE, change, admin, ctx);
  }

  @Put("sections/:sectionId/skills-order")
  async reorderSkills(
    @Param("sectionId") sectionId: string,
    @Body(new ZodValidationPipe(ReorderSkillTaxonomyInputSchema))
    body: ReorderSkillTaxonomyInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
    const change = await this.skills.reorder(sectionId, body);
    return this.record(ACTIONS.SKILLS_REORDER, change, admin, ctx);
  }

  /** Audit after the commit (best-effort, like every admin action). */
  private async record(
    action: SkillTaxonomyAuditAction,
    change: SkillTaxonomyChange,
    admin: AuthUser,
    ctx: AuditRequestContext,
  ): Promise<SkillTaxonomyView> {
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
