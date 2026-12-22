import { Injectable, Logger } from "@nestjs/common";

import { PrismaService } from "../../../infra/prisma/prisma.service";

import { AppleTokenClient } from "./apple-token-client";

/**
 * Sign in with Apple disconnect. At an Apple sign-in the app sends the
 * one-time authorization code; with the key set, the code is exchanged for
 * Apple's refresh token, kept on that Apple identity. When the account is
 * deleted, every kept token is revoked, which removes the app from the
 * person's "Sign in with Apple" list.
 *
 * Neither step ever fails what called it: without the key, a code or a
 * client id it does nothing, and Apple's errors are logged and swallowed.
 */
@Injectable()
export class AppleRevocationService {
  private readonly logger = new Logger(AppleRevocationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly apple: AppleTokenClient,
  ) {}

  /** After an Apple sign-in: keep the refresh token the code is worth. */
  async rememberFromCode(
    subject: string,
    clientId: string | null | undefined,
    code: string | null | undefined,
  ): Promise<void> {
    if (!code || !clientId || !this.apple.configured) return;
    try {
      const refreshToken = await this.apple.exchangeCode(code, clientId);
      if (!refreshToken) return;
      await this.prisma.authIdentity.updateMany({
        where: { provider: "APPLE", subject },
        data: { appleRefreshToken: refreshToken, appleClientId: clientId },
      });
    } catch (err) {
      this.logger.warn(
        `Keeping the Apple token failed: ${err instanceof Error ? err.name : "error"}`,
      );
    }
  }

  /**
   * After the account is deleted: revoke each kept Apple token. A revoked
   * token is forgotten; one Apple refused or could not be reached stays, so
   * it can be retried by hand. Without the key nothing is called.
   */
  async revokeForUser(userId: string): Promise<void> {
    if (!this.apple.configured) return;
    try {
      const identities = await this.prisma.authIdentity.findMany({
        where: {
          userId,
          provider: "APPLE",
          appleRefreshToken: { not: null },
          appleClientId: { not: null },
        },
        select: { id: true, appleRefreshToken: true, appleClientId: true },
      });
      for (const identity of identities) {
        const revoked = await this.apple.revokeRefreshToken(
          identity.appleRefreshToken as string,
          identity.appleClientId as string,
        );
        if (!revoked) continue;
        await this.prisma.authIdentity.update({
          where: { id: identity.id },
          data: { appleRefreshToken: null, appleClientId: null },
        });
      }
    } catch (err) {
      this.logger.warn(
        `Apple disconnect failed: ${err instanceof Error ? err.name : "error"}`,
      );
    }
  }
}
