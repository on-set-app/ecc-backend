import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UsePipes,
} from '@nestjs/common';

import {
  BlockProducerInput as BlockProducerInputSchema,
  CreateTalentProfileInput as CreateTalentProfileInputSchema,
  UpdateTalentPrivacyInput as UpdateTalentPrivacyInputSchema,
  UpdateTalentProfileInput as UpdateTalentProfileInputSchema,
  type BlockProducerInput,
  type CreateTalentProfileInput,
  type TalentPublicView,
  type UpdateTalentPrivacyInput,
  type UpdateTalentProfileInput,
} from '@shared';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RoleScope } from '../../common/decorators/role-scope.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

import { toTalentPublicView, type TalentWithMedia } from './talent.mapper';
import { TalentService } from './talent.service';

@RoleScope('TALENT')
@Controller({ path: 'talents', version: '1' })
export class TalentController {
  constructor(private readonly talent: TalentService) {}

  @Post('me')
  @Roles('TALENT')
  @UsePipes(new ZodValidationPipe(CreateTalentProfileInputSchema))
  async createOwn(
    @CurrentUser() user: AuthUser,
    @Body() body: CreateTalentProfileInput,
  ): Promise<TalentPublicView> {
    const profile = await this.talent.createForUser(user.userId, body);
    return toTalentPublicView(profile as TalentWithMedia);
  }

  @Get('me')
  @Roles('TALENT')
  async getOwn(@CurrentUser() user: AuthUser): Promise<TalentPublicView> {
    const profile = await this.talent.getOwn(user.userId);
    return toTalentPublicView(profile as TalentWithMedia);
  }

  @Patch('me')
  @Roles('TALENT')
  @UsePipes(new ZodValidationPipe(UpdateTalentProfileInputSchema))
  async updateOwn(
    @CurrentUser() user: AuthUser,
    @Body() body: UpdateTalentProfileInput,
  ): Promise<TalentPublicView> {
    const profile = await this.talent.updateOwn(user.userId, body);
    return toTalentPublicView(profile as TalentWithMedia);
  }

  @Patch('me/privacy')
  @Roles('TALENT')
  @UsePipes(new ZodValidationPipe(UpdateTalentPrivacyInputSchema))
  async updatePrivacy(
    @CurrentUser() user: AuthUser,
    @Body() body: UpdateTalentPrivacyInput,
  ): Promise<TalentPublicView> {
    const profile = await this.talent.updatePrivacy(user.userId, body);
    return toTalentPublicView(profile as TalentWithMedia);
  }

  @Post('me/block')
  @Roles('TALENT')
  @HttpCode(204)
  @UsePipes(new ZodValidationPipe(BlockProducerInputSchema))
  async block(
    @CurrentUser() user: AuthUser,
    @Body() body: BlockProducerInput,
  ): Promise<void> {
    await this.talent.blockProducer(user.userId, body.producerId);
  }

  @Delete('me/block/:producerId')
  @Roles('TALENT')
  @HttpCode(204)
  async unblock(
    @CurrentUser() user: AuthUser,
    @Param('producerId') producerId: string,
  ): Promise<void> {
    await this.talent.unblockProducer(user.userId, producerId);
  }

  @Public()
  @Get(':id')
  async getById(
    @Param('id') id: string,
    @CurrentUser() viewer: AuthUser | undefined,
  ): Promise<TalentPublicView> {
    return this.talent.getPublicView(id, viewer?.userId);
  }
}
