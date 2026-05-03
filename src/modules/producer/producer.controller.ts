import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UsePipes,
} from '@nestjs/common';

import {
  CreateProducerProfileInput as CreateProducerProfileInputSchema,
  UpdateProducerProfileInput as UpdateProducerProfileInputSchema,
  type CreateProducerProfileInput,
  type ProducerPublicView,
  type UpdateProducerProfileInput,
} from '@shared';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RoleScope } from '../../common/decorators/role-scope.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

import { toProducerPublicView } from './producer.mapper';
import { ProducerService } from './producer.service';

@RoleScope('PRODUCER')
@Controller({ path: 'producers', version: '1' })
export class ProducerController {
  constructor(private readonly producer: ProducerService) {}

  @Post('me')
  @Roles('PRODUCER')
  @UsePipes(new ZodValidationPipe(CreateProducerProfileInputSchema))
  async createOwn(
    @CurrentUser() user: AuthUser,
    @Body() body: CreateProducerProfileInput,
  ): Promise<ProducerPublicView> {
    const profile = await this.producer.createForUser(user.userId, body);
    return toProducerPublicView(profile);
  }

  @Get('me')
  @Roles('PRODUCER')
  async getOwn(@CurrentUser() user: AuthUser): Promise<ProducerPublicView> {
    const profile = await this.producer.getOwn(user.userId);
    return toProducerPublicView(profile);
  }

  @Patch('me')
  @Roles('PRODUCER')
  @UsePipes(new ZodValidationPipe(UpdateProducerProfileInputSchema))
  async updateOwn(
    @CurrentUser() user: AuthUser,
    @Body() body: UpdateProducerProfileInput,
  ): Promise<ProducerPublicView> {
    const profile = await this.producer.updateOwn(user.userId, body);
    return toProducerPublicView(profile);
  }

  @Public()
  @Get(':id')
  async getById(@Param('id') id: string): Promise<ProducerPublicView> {
    return this.producer.getPublicView(id);
  }
}
