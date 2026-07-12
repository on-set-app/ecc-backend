import { Injectable } from '@nestjs/common';

import { NotFoundError } from '../../common/errors/app-error';
import { PrismaService } from '../../infra/prisma/prisma.service';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Sync the user's preferred language. Used by mobile on session hydrate
   * + when the user toggles language so server-side rendering of
   * notifications + system messages matches what they actually see in
   * the app. No-op if the locale already matches.
   */
  async setLocale(userId: string, locale: 'en' | 'ar'): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { locale },
    });
  }

  async softDeleteAccount(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw new NotFoundError('User not found');

    const now = new Date();

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { deletedAt: now },
      }),
      this.prisma.talentProfile.updateMany({
        where: { userId, deletedAt: null },
        data: { deletedAt: now, visibility: 'HIDDEN' },
      }),
      this.prisma.producerProfile.updateMany({
        where: { userId, deletedAt: null },
        data: { deletedAt: now },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      }),
    ]);
  }
}
