import { Body, Controller, HttpCode, Post } from "@nestjs/common";

import {
  HideContentInput as HideContentInputSchema,
  UnhideContentInput as UnhideContentInputSchema,
  type ContentVisibilityView,
  type HideContentInput,
  type UnhideContentInput,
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

import { ContentVisibilityService } from "./content-visibility.service";
import {
  HIDEABLE_AUDIT_SUBJECT,
  MODERATION_AUDIT_ACTIONS,
} from "./moderation.constants";

// =============================================================================
// Direct takedown, outside a report: hide or unhide a project or profile.
//
//   POST /v1/admin/moderation/hide     { subjectType, subjectId, reason }
//   POST /v1/admin/moderation/unhide   { subjectType, subjectId }
//
// 409 CONTENT_ALREADY_HIDDEN / CONTENT_NOT_HIDDEN on the wrong state.
// =============================================================================
@RoleScope("ADMIN")
@Controller({ path: "admin/moderation", version: "1" })
@Roles("ADMIN")
export class ModerationAdminController {
  constructor(
    private readonly visibility: ContentVisibilityService,
    private readonly audit: AuditService,
  ) {}

  @Post("hide")
  @HttpCode(200)
  async hide(
    @Body(new ZodValidationPipe(HideContentInputSchema)) body: HideContentInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ContentVisibilityView> {
    const view = await this.visibility.hide(
      body.subjectType,
      body.subjectId,
      admin.userId,
      body.reason,
    );
    await this.audit.log(
      admin.userId,
      MODERATION_AUDIT_ACTIONS.CONTENT_HIDE,
      HIDEABLE_AUDIT_SUBJECT[body.subjectType],
      body.subjectId,
      { reason: body.reason },
      ctx,
    );
    return view;
  }

  @Post("unhide")
  @HttpCode(200)
  async unhide(
    @Body(new ZodValidationPipe(UnhideContentInputSchema))
    body: UnhideContentInput,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<ContentVisibilityView> {
    const view = await this.visibility.unhide(body.subjectType, body.subjectId);
    await this.audit.log(
      admin.userId,
      MODERATION_AUDIT_ACTIONS.CONTENT_UNHIDE,
      HIDEABLE_AUDIT_SUBJECT[body.subjectType],
      body.subjectId,
      undefined,
      ctx,
    );
    return view;
  }
}
