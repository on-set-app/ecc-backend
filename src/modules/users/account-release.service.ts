import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";

import { ACCOUNT_HOLD_RELEASE_DAYS, Events } from "@shared";

import { emitSettled } from "../../common/events/emit-settled";
import { PrismaService } from "../../infra/prisma/prisma.service";

import type { ClosureEvents } from "./account-closure";
import { releaseHeldActivity, type AccountParties } from "./account-hold";

// =============================================================================
// Update 5 — day 7 of the 30-day window: the held offers and applications
// are released.
// -----------------------------------------------------------------------------
// A deleted account can be restored for ACCOUNT_RESTORE_WINDOW_DAYS (30), but
// the people waiting on its open offers and applications should not wait a
// month. ACCOUNT_HOLD_RELEASE_DAYS (7) after the deletion, this ends them:
// ISSUED offers cancelled, SUBMITTED / SHORTLISTED applications withdrawn —
// only the rows the deletion stamped (heldAt = User.deletedAt) — through
// the erase's own wind-down steps (account-closure.ts), so the producer
// hears of a withdrawal and the talent of a cancelled offer only when the
// producer is the one who left. Projects, roles, conversations, team places,
// invites and client links are not touched: they stay on hold until a
// restore or the erase.
//
// NOT behind ACCOUNT_ERASURE_ENABLED: it erases nothing and always runs, in
// the hourly verification-retention job, before the erase. Up to
// ACCOUNT_RELEASE_BATCH accounts per run, oldest deletion first, each on its
// own (a failure is logged and retried next hour).
//
// Per account, in ONE transaction that starts by stamping User.holdReleasedAt,
// keyed on the deletion's own instant and on holdReleasedAt still being
// empty: a second run finds nothing to do, and a restore that takes the
// account's row first leaves the release nothing (the account is no longer
// deleted). A restore after it is partial (account-restore.service.ts).
// =============================================================================

export const ACCOUNT_RELEASE_BATCH = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const TX_TIMEOUT_MS = 60_000;

export interface ReleasableAccount {
  readonly id: string;
  readonly deletedAt: Date;
  readonly talentProfile: { readonly id: string } | null;
  readonly producerProfile: { readonly id: string } | null;
}

@Injectable()
export class AccountReleaseService {
  private readonly logger = new Logger(AccountReleaseService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * Release up to `limit` accounts deleted at least ACCOUNT_HOLD_RELEASE_DAYS
   * before `now`, not erased, not yet released. Returns how many it
   * released.
   */
  async releaseDueHolds(
    now: Date = new Date(),
    limit: number = ACCOUNT_RELEASE_BATCH,
  ): Promise<number> {
    const cutoff = new Date(now.getTime() - ACCOUNT_HOLD_RELEASE_DAYS * DAY_MS);
    const due = await this.prisma.user.findMany({
      where: {
        deletedAt: { not: null, lte: cutoff },
        erasedAt: null,
        holdReleasedAt: null,
        role: { not: "ADMIN" },
      },
      orderBy: { deletedAt: "asc" },
      take: limit,
      select: {
        id: true,
        deletedAt: true,
        talentProfile: { select: { id: true } },
        producerProfile: { select: { id: true } },
      },
    });
    let released = 0;
    for (const account of due) {
      try {
        if (await this.release(account as ReleasableAccount, now)) {
          released += 1;
        }
      } catch (err) {
        this.logger.error(
          `Releasing the hold of account ${account.id} failed; retried next run: ${err instanceof Error ? err.message : String(err)}`,
          err instanceof Error ? err.stack : undefined,
        );
      }
    }
    return released;
  }

  private async release(
    account: ReleasableAccount,
    now: Date,
  ): Promise<boolean> {
    const parties: AccountParties = {
      userId: account.id,
      talentId: account.talentProfile?.id ?? null,
      producerId: account.producerProfile?.id ?? null,
    };
    const events = await this.prisma.$transaction(
      async (tx): Promise<ClosureEvents | null> => {
        const { count } = await tx.user.updateMany({
          where: {
            id: account.id,
            deletedAt: account.deletedAt,
            erasedAt: null,
            holdReleasedAt: null,
          },
          data: { holdReleasedAt: now },
        });
        if (count === 0) return null;
        return releaseHeldActivity(tx, parties, account.deletedAt, now);
      },
      { timeout: TX_TIMEOUT_MS, maxWait: 10_000 },
    );
    if (!events) return false;

    // After commit, through the ordinary paths: the notification listener
    // tells the other side, and the messaging listener narrates into the
    // (still held) conversation.
    for (const payload of events.bookingsCancelled) {
      await emitSettled(this.events, Events.BookingCancelled, payload);
    }
    for (const payload of events.applicationsWithdrawn) {
      await emitSettled(this.events, Events.ApplicationWithdrawn, payload);
    }
    return true;
  }
}
