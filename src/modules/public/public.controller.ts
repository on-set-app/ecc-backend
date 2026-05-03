import { Controller, Get, Param } from '@nestjs/common';

import type { ProducerPublicView, TalentPublicView } from '@shared';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RoleScope } from '../../common/decorators/role-scope.decorator';
import { ProducerService } from '../producer/producer.service';
import { TalentService } from '../talent/talent.service';

@RoleScope('PUBLIC')
@Controller({ path: 'public', version: '1' })
export class PublicController {
  constructor(
    private readonly talent: TalentService,
    private readonly producer: ProducerService,
  ) {}

  @Public()
  @Get('talents/:id')
  async getTalent(
    @Param('id') id: string,
    @CurrentUser() viewer: AuthUser | undefined,
  ): Promise<TalentPublicView> {
    return this.talent.getPublicView(id, viewer?.userId);
  }

  @Public()
  @Get('producers/:id')
  async getProducer(@Param('id') id: string): Promise<ProducerPublicView> {
    return this.producer.getPublicView(id);
  }
}
