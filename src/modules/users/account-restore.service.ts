import { Injectable } from "@nestjs/common";

import type { User } from "@prisma/client";

import { PrincipalStatusService } from "../../infra/principal/principal-status.service";
import { PrismaService } from "../../infra/prisma/prisma.service";

import { isRestorable, releaseAccountHold } from "./account-hold";

// =============================================================================
// Update 5: bringing a deleted account back.
// -----------------------------------------------------------------------------
// Two doors: the owner signs in again within ACCOUNT_RESTORE_WINDOW_DAYS of
// deleting (every sign-in door calls restoreOnSignIn), or an admin restores
// it from the back office at any time before the erase (restoreByAdmin).
// Either way the account, the profiles that went down with it (same
// deletedAt instant) and everything put on hold at that instant come back,
// in one transaction. Old sessions stay revoked: the sign-in that restores
// issues the only live one.
//
// Self-delete forces the talent profile HIDDEN and keeps the visibility it
// had (heldFromVisibility); a restore puts that back. An account deleted
// before that was kept comes back PUBLIC (the default), as the admin restore
// always did. A moderation hide (hiddenAt) is separate and survives.
// =============================================================================

@Injectable()
export class AccountRestoreService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly principals: PrincipalStatusService,
  ) {}

  /**
   * For a sign-in door that found `user` deleted. Within the window: the
   * restored row (the door signs it in and answers accountRestored). Past
   * it, or erased: null (the door answers ACCOUNT_LOCKED as before).
   */
  async restoreOnSignIn<U extends User>(
    user: U,
    now: Date = new Date(),
  ): Promise<U | null> {
    if (!isRestorable(user, now)) return null;
    const restored = await this.restore(user.id, user.deletedAt as Date);
    return restored ? ({ ...user, ...restored } as U) : null;
  }

  /**
   * The back office's restore: any deleted account not yet erased. False
   * when it is not deleted (or was restored meanwhile).
   */
  async restoreByAdmin(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { deletedAt: true, erasedAt: true },
    });
    if (!user?.deletedAt || user.erasedAt) return false;
    return (await this.restore(userId, user.deletedAt)) !== null;
  }

  /**
   * Keyed on the lock's own instant: two racing restores (or a restore
   * racing the erase, which stamps erasedAt) change it once.
   */
  private async restore(userId: string, lockedAt: Date): Promise<User | null> {
    const restored = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id: userId, deletedAt: lockedAt, erasedAt: null },
        data: { deletedAt: null },
      });
      if (count === 0) return null;
      const talent = await tx.talentProfile.findFirst({
        where: { userId, deletedAt: lockedAt },
        select: { heldFromVisibility: true },
      });
      if (talent) {
        await tx.talentProfile.updateMany({
          where: { userId, deletedAt: lockedAt },
          data: {
            deletedAt: null,
            visibility: talent.heldFromVisibility ?? "PUBLIC",
            heldFromVisibility: null,
          },
        });
      }
      await tx.producerProfile.updateMany({
        where: { userId, deletedAt: lockedAt },
        data: { deletedAt: null },
      });
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        include: {
          talentProfile: { select: { id: true } },
          producerProfile: { select: { id: true } },
        },
      });
      await releaseAccountHold(
        tx,
        {
          userId,
          talentId: user.talentProfile?.id ?? null,
          producerId: user.producerProfile?.id ?? null,
        },
        lockedAt,
      );
      const { talentProfile: _t, producerProfile: _p, ...row } = user;
      return row;
    });
    if (restored) await this.principals.invalidate(userId);
    return restored;
  }
}
