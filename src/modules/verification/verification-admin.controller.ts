import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';

import {
  ApproveVerificationInput as ApproveVerificationInputSchema,
  ListVerificationsQuery as ListVerificationsQuerySchema,
  ReadVerificationDocumentQuery as ReadVerificationDocumentQuerySchema,
  RejectVerificationInput as RejectVerificationInputSchema,
  type ApproveVerificationInput,
  type ListVerificationsQuery,
  type ReadVerificationDocumentQuery,
  type RejectVerificationInput,
  type VerificationDocumentView,
  type VerificationView,
} from '@shared';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { RoleScope } from '../../common/decorators/role-scope.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

import { VerificationService } from './verification.service';

@RoleScope('ADMIN')
@Controller({ path: 'admin/verifications', version: '1' })
@Roles('ADMIN')
export class VerificationAdminController {
  constructor(private readonly verifications: VerificationService) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(ListVerificationsQuerySchema)) query: ListVerificationsQuery,
  ): Promise<VerificationView[]> {
    return this.verifications.listForAdmin({ status: query.status });
  }

  /**
   * The only path to a stored identity document. Returns a signed URL that
   * expires in VERIFICATION_DOC_TTL_SECONDS — long enough to review, short
   * enough that a URL pasted into a ticket is dead before anyone else opens
   * it. 410 once retention has destroyed the object.
   */
  @Get(':id/document')
  async readDocument(
    @Param('id') id: string,
    @Query(new ZodValidationPipe(ReadVerificationDocumentQuerySchema))
    query: ReadVerificationDocumentQuery,
  ): Promise<VerificationDocumentView> {
    return this.verifications.readDocument(id, query.side);
  }

  @Post(':id/approve')
  @HttpCode(200)
  async approve(
    @Param('id') id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(ApproveVerificationInputSchema))
    body: ApproveVerificationInput,
  ): Promise<VerificationView> {
    return this.verifications.approve(id, admin.userId, body);
  }

  @Post(':id/reject')
  @HttpCode(200)
  async reject(
    @Param('id') id: string,
    @CurrentUser() admin: AuthUser,
    @Body(new ZodValidationPipe(RejectVerificationInputSchema)) body: RejectVerificationInput,
  ): Promise<VerificationView> {
    return this.verifications.reject(id, admin.userId, body);
  }
}
