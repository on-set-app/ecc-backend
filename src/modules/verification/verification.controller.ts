import { Body, Controller, Get, Post } from '@nestjs/common';

import {
  CreateVerificationInput as CreateVerificationInputSchema,
  type CreateVerificationInput,
  type VerificationView,
} from '@shared';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { RoleScope } from '../../common/decorators/role-scope.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

import { VerificationService } from './verification.service';

// Producer-side endpoints. Talents will get their own verification flows
// later (guardian consent for minors, ID for paid bookings) — for now
// this controller is producer-only.
@RoleScope('PRODUCER')
@Controller({ path: 'verifications', version: '1' })
@Roles('PRODUCER')
export class VerificationController {
  constructor(private readonly verifications: VerificationService) {}

  @Post()
  async submit(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateVerificationInputSchema)) body: CreateVerificationInput,
  ): Promise<VerificationView> {
    return this.verifications.create(user.userId, body);
  }

  @Get('me')
  async listMine(@CurrentUser() user: AuthUser): Promise<VerificationView[]> {
    return this.verifications.listForUser(user.userId);
  }
}
