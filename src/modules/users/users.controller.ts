import { Body, Controller, Delete, HttpCode, Patch } from '@nestjs/common';
import { z } from 'zod';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { RoleScope } from '../../common/decorators/role-scope.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

import { UsersService } from './users.service';

// Sprint 6 polish: Mobile syncs the active i18n language so notifications
// + system messages render in the user's actual app language. Default
// User.locale was 'ar' — but a user who runs the app in English saw
// system messages in Arabic. Mobile calls this on session hydrate.
const SetLocaleInput = z.object({
  locale: z.enum(['en', 'ar']),
});
type SetLocaleInput = z.infer<typeof SetLocaleInput>;

@RoleScope('AUTH')
@Controller({ path: 'me', version: '1' })
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Delete()
  @HttpCode(204)
  async deleteOwnAccount(@CurrentUser() user: AuthUser): Promise<void> {
    await this.users.softDeleteAccount(user.userId);
  }

  @Patch('locale')
  @HttpCode(200)
  async setLocale(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(SetLocaleInput)) body: SetLocaleInput,
  ): Promise<{ locale: 'en' | 'ar' }> {
    await this.users.setLocale(user.userId, body.locale);
    return { locale: body.locale };
  }
}
