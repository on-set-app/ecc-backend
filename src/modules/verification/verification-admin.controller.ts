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
  ApproveVerificationInput as ApproveVerificationInputSchema,
  ListVerificationsQuery as ListVerificationsQuerySchema,
  ReadVerificationDocumentQuery as ReadVerificationDocumentQuerySchema,
  RejectVerificationInput as RejectVerificationInputSchema,
  type AdminVerificationView,
  type ApproveVerificationInput,
  type ListVerificationsQuery,
  type ReadVerificationDocumentQuery,
  type RejectVerificationInput,
  type VerificationDocumentView,
  type VerificationView,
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

import { VerificationService } from "./verification.service";

@RoleScope("ADMIN")
@Controller({ path: "admin/verifications", version: "1" })
@Roles("ADMIN")
export class VerificationAdminController {
  constructor(
    private readonly verifications: VerificationService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(ListVerificationsQuerySchema))
    query: ListVerificationsQuery,
  ): Promise<AdminVerificationView[]> {
    return this.verifications.listForAdmin({ status: query.status });
  }

  /**
   * The only path to a stored identity document. Returns a signed URL that
   * expires in VERIFICATION_DOC_TTL_SECONDS — long enough to review, short
   * enough that a URL pasted into a ticket is dead before anyone else opens
   * it. 410 once retention has destroyed the object.
   */
  @Get(":id/document")
  async readDocument(
    @Param("id") id: string,
    @Query(new ZodValidationPipe(ReadVerificationDocumentQuerySchema))
    query: ReadVerificationDocumentQuery,
    @CurrentUser() admin: AuthUser,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<VerificationDocumentView> {
    const view = await this.verifications.readDocument(id, query.side);
    await this.audit.log(
      admin.userId,
      "admin.verification_document_read",
      "verification",
      id,
      { side: query.side },
      ctx,
    );
    return view;
  }

  @Post(":id/approve")
  @HttpCode(200)
  async approve(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(ApproveVerificationInputSchema))
    body: ApproveVerificationInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<VerificationView> {
    const updated = await this.verifications.approve(id, admin.userId, body);
    await this.audit.log(
      admin.userId,
      "admin.verification_approve",
      "verification",
      id,
      { referenceNumber: body.referenceNumber ?? null },
      ctx,
    );
    return updated;
  }

  @Post(":id/reject")
  @HttpCode(200)
  async reject(
    @Param("id") id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(RejectVerificationInputSchema))
    body: RejectVerificationInput,
    @AuditCtx() ctx: AuditRequestContext,
  ): Promise<VerificationView> {
    const updated = await this.verifications.reject(id, admin.userId, body);
    await this.audit.log(
      admin.userId,
      "admin.verification_reject",
      "verification",
      id,
      { reason: body.reason },
      ctx,
    );
    return updated;
  }
}
