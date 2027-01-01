import { Injectable } from "@nestjs/common";
import type {
  DeviceBuildType,
  DevicePlatform,
  DeviceToken,
} from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

@Injectable()
export class DeviceTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Idempotent register. Token is unique app-wide (Expo issues stable
   * tokens per device-app pair), so a returning user on the same
   * device hits the existing row and bumps lastSeenAt + reattaches
   * to the new userId. revokedAt is reset to null on every register
   * call — re-installing the app or re-granting permission produces
   * a fresh registration.
   */
  upsert(data: {
    userId: string;
    token: string;
    platform: DevicePlatform;
    buildType: DeviceBuildType;
  }): Promise<DeviceToken> {
    return this.prisma.deviceToken.upsert({
      where: { token: data.token },
      update: {
        userId: data.userId,
        platform: data.platform,
        buildType: data.buildType,
        lastSeenAt: new Date(),
        revokedAt: null,
      },
      create: {
        userId: data.userId,
        token: data.token,
        platform: data.platform,
        buildType: data.buildType,
      },
    });
  }

  /**
   * List all live (non-revoked) tokens for a set of users, in one query on
   * the (userId, revokedAt) index. Used by PushService fan-out, which passes
   * one user for a single notification and every recipient for a batch. We
   * don't filter by buildType here — caller chunks by buildType because
   * Expo's API expects per-credentials batches.
   *
   * UX phase B8: only for accounts whose push switch is on
   * (User.pushEnabled), in the same query, so a batch costs nothing extra
   * per user. Every push the API sends goes through this read (every tier,
   * and the app-icon badge rides on each one), so an account with push off
   * gets none; its tokens stay live for when it switches back on.
   */
  listLiveForUsers(userIds: readonly string[]): Promise<DeviceToken[]> {
    return this.prisma.deviceToken.findMany({
      where: {
        userId: { in: [...userIds] },
        revokedAt: null,
        // Update 5: nor for an account deleted this week (or erased).
        user: { pushEnabled: true, deletedAt: null },
      },
    });
  }

  /**
   * Mark a token as revoked. Used both by the explicit DELETE
   * /me/devices/:token endpoint (sign-out) and by PushService when
   * Expo's receipt API returns DeviceNotRegistered for the token.
   */
  async revoke(token: string): Promise<void> {
    await this.prisma.deviceToken.updateMany({
      where: { token, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Bulk-revoke for sign-out (revokes every live token for a user). */
  async revokeAllForUser(userId: string): Promise<number> {
    const result = await this.prisma.deviceToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return result.count;
  }
}
