import { Injectable } from "@nestjs/common";
import { Prisma, type User } from "@prisma/client";

import { PrincipalStatusService } from "../../infra/principal/principal-status.service";
import { PrismaService } from "../../infra/prisma/prisma.service";

import { isRestorable, releaseAccountHold } from "./account-hold";

// =============================================================================
// Update 5: bringing a deleted account back.
// -----------------------------------------------------------------------------
// Two doors: the owner signs in again (or resets the password) within
// ACCOUNT_RESTORE_WINDOW_DAYS (30) of deleting (every sign-in door calls
// restoreOnSignIn), or an admin restores it from the back office at any time
// before the erase (restoreByAdmin). Either way the account, the profiles
// that went down with it (same deletedAt instant) and everything still on
// hold from that instant come back, in one transaction. Old sessions stay
// revoked: the sign-in that restores issues the only live one.
//
// Before day 7 that is everything. After the day-7 release
// (User.holdReleasedAt) the restore is partial: the offers the release
// cancelled and the applications it withdrew stay that way (the other side
// was told), and their conversations stay as a withdrawal or cancellation
// leaves them (releaseAccountHold). Projects, roles, the other
// conversations, the profile, photos and visibility come back as before,
// the admin flag on accepted bookings goes, team places were never touched.
// The sign-in answers accountRestoredPartly, and holdReleasedAt is cleared.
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
   * restored row (the door signs it in and answers accountRestored, and
   * accountRestoredPartly when `partly`). Past it, or erased: null (the door
   * answers ACCOUNT_LOCKED as before).
   */
  async restoreOnSignIn<U extends User>(
    user: U,
    now: Date = new Date(),
  ): Promise<RestoredAccount<U> | null> {
    if (!isRestorable(user, now)) return null;
    const restored = await this.restore(user.id, user.deletedAt as Date);
    if (!restored) return null;
    return {
      user: { ...user, ...restored.user } as U,
      partly: restored.partly,
    };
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
   * racing the erase, which stamps erasedAt) change it once. The User row is
   * locked first, so a restore racing the day-7 release either runs before
   * it (the release then finds the account live and does nothing) or after
   * it (and reads its holdReleasedAt).
   */
  private async restore(
    userId: string,
    lockedAt: Date,
  ): Promise<RestoredAccount<User> | null> {
    const restored = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`,
      );
      const current = await tx.user.findUnique({
        where: { id: userId },
        select: { deletedAt: true, erasedAt: true, holdReleasedAt: true },
      });
      if (
        !current ||
        current.erasedAt !== null ||
        current.deletedAt?.getTime() !== lockedAt.getTime()
      ) {
        return null;
      }
      const releasedAt = current.holdReleasedAt;
      await tx.user.update({
        where: { id: userId },
        data: { deletedAt: null, holdReleasedAt: null },
      });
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
        releasedAt,
      );
      const { talentProfile: _t, producerProfile: _p, ...row } = user;
      return { user: row, partly: releasedAt !== null };
    });
    if (restored) await this.principals.invalidate(userId);
    return restored;
  }
}

/** A deleted account a sign-in brought back. */
export interface RestoredAccount<U> {
  readonly user: U;
  /** It came back after the day-7 release (TokenPair.accountRestoredPartly). */
  readonly partly: boolean;
}

/** The TokenPair keys of a sign-in that restored (or did not restore). */
export function restoredFlags(
  restored: { readonly partly: boolean } | null | undefined,
): { accountRestored?: true; accountRestoredPartly?: true } {
  if (!restored) return {};
  return restored.partly
    ? { accountRestored: true, accountRestoredPartly: true }
    : { accountRestored: true };
}
