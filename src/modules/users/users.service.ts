import { Injectable } from "@nestjs/common";

import { EventEmitter2 } from "@nestjs/event-emitter";
import type { ConsentDoc } from "@prisma/client";

import { Events, isKnownConsentDocVersion, type SessionUser } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import {
  AccountSuspendedError,
  ConsentVersionUnknownError,
} from "../../common/errors/domain-errors";
import { PrincipalStatusService } from "../../infra/principal/principal-status.service";
import { PrismaService } from "../../infra/prisma/prisma.service";

import { AppleRevocationService } from "../auth/apple/apple-revocation.service";
import { readTypePending, toTokenUser } from "../auth/session-user";
import { GuardianMinors } from "../guardian/guardian-minors";

import { closeAccountActivity } from "./account-closure";
import { emitSettled } from "../../common/events/emit-settled";

export interface ConsentDocAcceptance {
  readonly doc: ConsentDoc;
  readonly version: string;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly principals: PrincipalStatusService,
    private readonly events: EventEmitter2,
    // UX phase B7: the `guardian` flag of the session user.
    private readonly guardianMinors: GuardianMinors,
    // Sign in with Apple disconnect on account deletion.
    private readonly appleTokens: AppleRevocationService,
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
      if (!isKnownConsentDocVersion(doc, version)) {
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
   * UX phase B1: GET /v1/me — the account as every token answer describes
   * it (TokenPair.user), read now: a type or a verification set a moment
   * ago shows here before the next refresh.
   */
  async me(userId: string): Promise<SessionUser> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    return toTokenUser(
      user,
      await readTypePending(this.prisma, userId),
      this.guardianMinors.isOn(),
    );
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
   * Round 4: the name step (PATCH /v1/me). The password and Apple/Google
   * sign-ups take no name, so the app sends it here once the account
   * exists. The value is already sanitised by SafeNameField(2, 120) — the
   * rule otp/verify's signup block applies — and stored as it is there.
   */
  async setFullName(userId: string, fullName: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { fullName },
    });
  }

  /**
   * Decision H (2026-09-15): "delete my account" LOCKS the account. Profiles
   * are hidden, sessions revoked and every guard refuses the user from the
   * next request on; an admin can restore it, and the erasure job (D4)
   * removes it for good after the retention window.
   *
   * QA 2026-11-02: the lock now also winds down what the account was part
   * of (see account-closure.ts) in the same transaction, and a SUSPENDED
   * account cannot delete itself — deleting would hide the suspension from
   * the admin user page, so the app points the user to support instead.
   */
  async softDeleteAccount(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        talentProfile: { select: { id: true } },
        producerProfile: { select: { id: true } },
      },
    });
    if (!user || user.deletedAt) throw new NotFoundError("User not found");
    if (user.suspendedAt) {
      throw new AccountSuspendedError(
        "Account suspended",
        "A suspended account cannot be deleted. Contact support.",
      );
    }

    const now = new Date();

    const events = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { deletedAt: now },
      });
      await tx.talentProfile.updateMany({
        where: { userId, deletedAt: null },
        data: { deletedAt: now, visibility: "HIDDEN" },
      });
      await tx.producerProfile.updateMany({
        where: { userId, deletedAt: null },
        data: { deletedAt: now },
      });
      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
      return closeAccountActivity(tx, {
        userId,
        talentId: user.talentProfile?.id ?? null,
        producerId: user.producerProfile?.id ?? null,
        now,
      });
    });
    await this.principals.invalidate(userId);

    // After commit, through the ordinary paths: the notification listener
    // tells the other side, and the messaging listener narrates.
    for (const payload of events.bookingsCancelled) {
      await emitSettled(this.events, Events.BookingCancelled, payload);
    }
    for (const payload of events.applicationsWithdrawn) {
      await emitSettled(this.events, Events.ApplicationWithdrawn, payload);
    }
    // Apple requires revoking the user's Apple tokens on deletion. After the
    // commit and best-effort: skipped without the key, never fails this.
    await this.appleTokens.revokeForUser(userId);
  }
}
