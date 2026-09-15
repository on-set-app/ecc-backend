import { Injectable } from "@nestjs/common";

import { isKnownLegalVersion, type ConsentDoc } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { ConsentVersionUnknownError } from "../../common/errors/domain-errors";
import { PrincipalStatusService } from "../../infra/principal/principal-status.service";
import { PrismaService } from "../../infra/prisma/prisma.service";

export interface ConsentDocAcceptance {
  readonly doc: ConsentDoc;
  readonly version: string;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly principals: PrincipalStatusService,
  ) {}

  /**
   * Append versioned consent rows (one per document). UserConsent is
   * append-only by design — re-acceptance records a fresh row; history is
   * the audit trail. Versions are validated against the whitelist so a
   * stale or tampered client can never store an unverifiable consent.
   */
  async recordConsent(
    userId: string,
    docs: readonly ConsentDocAcceptance[],
    locale: "en" | "ar",
  ): Promise<void> {
    for (const { doc, version } of docs) {
      if (!isKnownLegalVersion(version)) {
        throw new ConsentVersionUnknownError(
          "Unknown legal document version",
          `Version ${version} is not an accepted ${doc} version.`,
        );
      }
    }
    await this.prisma.userConsent.createMany({
      data: docs.map(({ doc, version }) => ({ userId, doc, version, locale })),
    });
  }

  /**
   * Sync the user's preferred language. Used by mobile on session hydrate
   * + when the user toggles language so server-side rendering of
   * notifications + system messages matches what they actually see in
   * the app. No-op if the locale already matches.
   */
  async setLocale(userId: string, locale: "en" | "ar"): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { locale },
    });
  }

  /**
   * Decision H (2026-09-15): "delete my account" LOCKS the account. Profiles
   * are hidden, sessions revoked and every guard refuses the user from the
   * next request on; an admin can restore it, and the erasure job (D4)
   * removes it for good after the retention window.
   */
  async softDeleteAccount(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw new NotFoundError("User not found");

    const now = new Date();

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { deletedAt: now },
      }),
      this.prisma.talentProfile.updateMany({
        where: { userId, deletedAt: null },
        data: { deletedAt: now, visibility: "HIDDEN" },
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
    await this.principals.invalidate(userId);
  }
}
