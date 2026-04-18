import { Controller, Delete, HttpCode } from '@nestjs/common';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';

import { UsersService } from './users.service';

@Controller({ path: 'me', version: '1' })
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Delete()
  @HttpCode(204)
  async deleteOwnAccount(@CurrentUser() user: AuthUser): Promise<void> {
    await this.users.softDeleteAccount(user.userId);
  }
}
