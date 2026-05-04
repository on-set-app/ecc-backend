import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';

import {
  ListVerificationsQuery as ListVerificationsQuerySchema,
  RejectVerificationInput as RejectVerificationInputSchema,
  type ListVerificationsQuery,
  type RejectVerificationInput,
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

  @Post(':id/approve')
  @HttpCode(200)
  async approve(
    @Param('id') id: string,
    @CurrentUser() admin: AuthUser,
  ): Promise<VerificationView> {
    return this.verifications.approve(id, admin.userId);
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
