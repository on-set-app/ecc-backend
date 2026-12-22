import { Injectable } from "@nestjs/common";

import { NotFoundError } from "../../common/errors/app-error";
import { PrismaService } from "../../infra/prisma/prisma.service";

/** UX phase B8: the account's push switch (User.pushEnabled). */
@Injectable()
export class NotificationSettingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async getPushEnabled(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { pushEnabled: true },
    });
    if (!user) throw new NotFoundError("User not found");
    return user.pushEnabled;
  }

  async setPushEnabled(userId: string, pushEnabled: boolean): Promise<boolean> {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { pushEnabled },
      select: { pushEnabled: true },
    });
    return user.pushEnabled;
  }
}
