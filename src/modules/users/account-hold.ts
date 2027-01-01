import {
  ACCOUNT_HOLD_RELEASE_DAYS,
  ACCOUNT_RESTORE_WINDOW_DAYS,
  BookingAttentionReasons,
} from "@shared";

import type {
  ApplicationStatus,
  BookingStatus,
  ConversationStatus,
  Prisma,
  ProjectStatus,
} from "@prisma/client";

import { deriveConversation } from "../messaging/messaging.conversation";

import {
  cancelIssuedOffers,
  withdrawOpenApplications,
  type ClosureEvents,
} from "./account-closure";

// =============================================================================
// Update 5: the 30 days between "delete my account" and the erase.
// -----------------------------------------------------------------------------
// Deleting an account no longer winds down what it was part of (that moved
// to the erase job, account-erasure.service.ts). It puts it ON HOLD instead,
// in the same transaction as the lock, stamping every row it changes with the
// lock's own instant (User.deletedAt), so a restore reverses exactly what the
// deletion did and nothing else:
//
//   talent   → SUBMITTED / SHORTLISTED applications: heldAt (status kept).
//   both     → ISSUED offers: heldAt (status kept).
//              ACCEPTED bookings: queued for an admin (BookingAttention), as
//              before; a restore takes back the flag this deletion raised.
//              Open threads: closed and archived, the status they had kept
//              in heldFromStatus.
//   producer → PUBLISHED / PENDING_REVIEW projects: CLOSED, the status kept
//              in heldFromStatus; their open roles closed (heldAt).
//
// Held applications and offers are hidden from the other side and refuse
// every change (ON_HOLD) — see the heldAt filters in the application,
// booking, project and client-link modules. Team places, project invites
// and client links are left alone: the account cannot act while it is
// locked, and the erase handles them.
//
// Nothing here emits an event: the other side is told nothing at hold time
// (a restore would otherwise have to un-tell them).
//
// The 30-day window (ACCOUNT_RESTORE_WINDOW_DAYS) has one step in the
// middle. At day 7 (ACCOUNT_HOLD_RELEASE_DAYS) releaseHeldActivity ends the
// held offers and applications — only the rows stamped with this deletion's
// instant — through the same code the erase uses (account-closure.ts), so
// the other side is told through the ordinary withdrawal and cancellation
// paths and is not kept waiting a month. Everything else stays on hold until
// a restore or the erase.
// =============================================================================

export interface AccountParties {
  readonly userId: string;
  readonly talentId: string | null;
  readonly producerId: string | null;
}

const OPEN_APPLICATION_STATUSES = ["SUBMITTED", "SHORTLISTED"] as const;
const LIVE_PROJECT_STATUSES: readonly ProjectStatus[] = [
  "PUBLISHED",
  "PENDING_REVIEW",
];
const CONVERSATION_STATUSES: readonly ConversationStatus[] = [
  "PENDING",
  "CONFIRMED",
  "ARCHIVED",
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** When a deletion at `deletedAt` stops being restorable by signing in. */
export function restorableUntil(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + ACCOUNT_RESTORE_WINDOW_DAYS * DAY_MS);
}

/** When the day-7 release ends a deletion's held offers and applications. */
export function releaseAt(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + ACCOUNT_HOLD_RELEASE_DAYS * DAY_MS);
}

/** A deleted, not yet erased account whose window is still open at `now`. */
export function isRestorable(
  user: { readonly deletedAt: Date | null; readonly erasedAt: Date | null },
  now: Date,
): boolean {
  return (
    user.deletedAt !== null &&
    user.erasedAt === null &&
    restorableUntil(user.deletedAt).getTime() > now.getTime()
  );
}

function partyWhere(parties: AccountParties): Prisma.BookingWhereInput[] {
  const party: Prisma.BookingWhereInput[] = [];
  if (parties.talentId) party.push({ talentId: parties.talentId });
  if (parties.producerId) party.push({ producerId: parties.producerId });
  return party;
}

/**
 * Put the account's activity on hold at `now` (= the new User.deletedAt).
 * Runs inside the caller's transaction.
 */
export async function holdAccountActivity(
  tx: Prisma.TransactionClient,
  parties: AccountParties,
  now: Date,
): Promise<void> {
  const party = partyWhere(parties);
  if (party.length === 0) return;

  // --- Offers: on hold, either side -----------------------------------------
  await tx.booking.updateMany({
    where: { status: "ISSUED", heldAt: null, OR: party },
    data: { heldAt: now },
  });

  // --- Confirmed days: flag for an admin, never cancel silently -------------
  const accepted = await tx.booking.findMany({
    where: { status: "ACCEPTED", OR: party },
    select: { id: true },
  });
  if (accepted.length > 0) {
    // skipDuplicates: a booking already queued (the other side deleted
    // first) keeps its original flag.
    await tx.bookingAttention.createMany({
      data: accepted.map((b) => ({
        bookingId: b.id,
        reason: BookingAttentionReasons.AccountDeleted,
        userId: parties.userId,
        createdAt: now,
      })),
      skipDuplicates: true,
    });
  }

  // --- Conversations: closed, the status remembered --------------------------
  // One statement per status, so each row keeps its own (Prisma cannot copy
  // one column into another in an updateMany).
  for (const status of CONVERSATION_STATUSES) {
    await tx.thread.updateMany({
      where: {
        closedAt: null,
        conversationStatus: status,
        OR: party as Prisma.ThreadWhereInput[],
      },
      data: {
        closedAt: now,
        heldAt: now,
        heldFromStatus: status,
        conversationStatus: "ARCHIVED",
      },
    });
  }

  // --- Producer: the live calls read as closed ------------------------------
  if (parties.producerId) {
    for (const status of LIVE_PROJECT_STATUSES) {
      const projects = await tx.project.findMany({
        where: { producerId: parties.producerId, deletedAt: null, status },
        select: { id: true },
      });
      const projectIds = projects.map((p) => p.id);
      if (projectIds.length === 0) continue;
      await tx.project.updateMany({
        where: { id: { in: projectIds }, status },
        data: {
          status: "CLOSED",
          closedAt: now,
          heldAt: now,
          heldFromStatus: status,
        },
      });
      await tx.role.updateMany({
        where: { projectId: { in: projectIds }, closedAt: null },
        data: { closedAt: now, heldAt: now },
      });
    }
  }

  // --- Talent: the open applications on hold --------------------------------
  if (parties.talentId) {
    await tx.application.updateMany({
      where: {
        talentId: parties.talentId,
        status: { in: [...OPEN_APPLICATION_STATUSES] },
        heldAt: null,
      },
      data: { heldAt: now },
    });
  }
}

/**
 * Day 7: end the offers and applications the deletion at `lockedAt` put on
 * hold — only the rows stamped with that very instant. ISSUED offers are
 * cancelled, SUBMITTED / SHORTLISTED applications withdrawn, and their hold
 * marker cleared, through the erase's own wind-down steps. Returns the
 * events to emit after commit: the producer hears of a withdrawal, the
 * talent of a cancelled offer only when the producer is the one who left.
 * Runs inside the caller's transaction.
 */
export async function releaseHeldActivity(
  tx: Prisma.TransactionClient,
  parties: AccountParties,
  lockedAt: Date,
  now: Date,
): Promise<ClosureEvents> {
  const bookingsCancelled = await cancelIssuedOffers(tx, parties, now, {
    heldAt: lockedAt,
  });
  const applicationsWithdrawn = parties.talentId
    ? await withdrawOpenApplications(tx, parties.talentId, {
        heldAt: lockedAt,
      })
    : [];
  return { bookingsCancelled, applicationsWithdrawn };
}

/**
 * Undo holdAccountActivity for the deletion at `lockedAt`: only the rows
 * stamped with that very instant come back. Runs inside the caller's
 * transaction.
 *
 * A thread stays closed if, meanwhile, its talent blocked its producer (a
 * block closes their conversations; the hold must not reopen one). An offer
 * or a thread whose other party is deleted too stays held, re-stamped with
 * that party's deletion instant.
 *
 * After the day-7 release (`releasedAt`, the account's holdReleasedAt), the
 * offers it cancelled and the applications it withdrew are no longer held
 * and stay as they are. A held thread whose application or offer the
 * release ended is left as the ordinary withdrawal or cancellation leaves a
 * thread (deriveConversation): closed after a withdrawal, open and PENDING
 * after an offer cancelled before it was accepted.
 */
export async function releaseAccountHold(
  tx: Prisma.TransactionClient,
  parties: AccountParties,
  lockedAt: Date,
  releasedAt: Date | null = null,
): Promise<void> {
  const party = partyWhere(parties);
  if (party.length === 0) return;

  // An offer whose OTHER party has deleted their account too stays held,
  // now under that deletion, so that one's restore (or erase) settles it.
  const offers = await tx.booking.findMany({
    where: { heldAt: lockedAt, OR: party },
    select: {
      id: true,
      talentId: true,
      talent: { select: { user: { select: { deletedAt: true } } } },
      producer: { select: { user: { select: { deletedAt: true } } } },
    },
  });
  for (const offer of offers) {
    const other =
      offer.talentId === parties.talentId
        ? offer.producer.user.deletedAt
        : offer.talent.user.deletedAt;
    await tx.booking.updateMany({
      where: { id: offer.id, heldAt: lockedAt },
      data: { heldAt: other },
    });
  }

  // The flag this deletion raised, if nobody has handled it yet.
  await tx.bookingAttention.deleteMany({
    where: {
      userId: parties.userId,
      reason: BookingAttentionReasons.AccountDeleted,
      createdAt: lockedAt,
      resolvedAt: null,
    },
  });

  const threads = await tx.thread.findMany({
    where: { heldAt: lockedAt, OR: party as Prisma.ThreadWhereInput[] },
    select: {
      id: true,
      talentId: true,
      producerId: true,
      heldFromStatus: true,
      talent: {
        select: {
          blockedProducers: true,
          user: { select: { deletedAt: true } },
        },
      },
      producer: { select: { user: { select: { deletedAt: true } } } },
      application: {
        select: {
          status: true,
          // The latest offer, in the order the conversation derives from
          // (MessagingRepository.syncConversation).
          bookings: {
            orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
            take: 1,
            select: { status: true, acceptedAt: true, cancelledAt: true },
          },
        },
      },
    },
  });
  for (const thread of threads) {
    const ended = releasedAt
      ? endedByRelease(thread.application, releasedAt)
      : null;
    const other =
      thread.talentId === parties.talentId
        ? thread.producer.user.deletedAt
        : thread.talent.user.deletedAt;
    const blocked = thread.talent.blockedProducers.includes(thread.producerId);
    if (ended && !ended.open) {
      // Withdrawn by the release: closed, as a withdrawal leaves it.
      await tx.thread.updateMany({
        where: { id: thread.id, heldAt: lockedAt },
        data: {
          heldAt: null,
          heldFromStatus: null,
          conversationStatus: ended.status,
        },
      });
      continue;
    }
    if (other) {
      // The other party is deleted too: still closed, now held for them.
      await tx.thread.updateMany({
        where: { id: thread.id, heldAt: lockedAt },
        data: {
          heldAt: other,
          ...(ended ? { heldFromStatus: ended.status } : {}),
        },
      });
      continue;
    }
    await tx.thread.updateMany({
      where: { id: thread.id, heldAt: lockedAt },
      data: blocked
        ? { heldAt: null, heldFromStatus: null }
        : {
            closedAt: null,
            heldAt: null,
            heldFromStatus: null,
            conversationStatus:
              ended?.status ?? thread.heldFromStatus ?? "PENDING",
          },
    });
  }

  if (parties.producerId) {
    for (const status of LIVE_PROJECT_STATUSES) {
      await tx.project.updateMany({
        where: {
          producerId: parties.producerId,
          heldAt: lockedAt,
          heldFromStatus: status,
        },
        data: {
          status,
          closedAt: null,
          heldAt: null,
          heldFromStatus: null,
        },
      });
    }
    await tx.role.updateMany({
      where: {
        heldAt: lockedAt,
        project: { producerId: parties.producerId },
      },
      data: { closedAt: null, heldAt: null },
    });
  }

  if (parties.talentId) {
    await tx.application.updateMany({
      where: { talentId: parties.talentId, heldAt: lockedAt },
      data: { heldAt: null },
    });
  }
}

/**
 * The conversation an ordinary withdrawal or cancellation would have left,
 * when the day-7 release at `releasedAt` ended this thread's application
 * (WITHDRAWN: only the release withdraws an application on hold) or its
 * latest offer (cancelled at that instant); null when it ended neither.
 */
function endedByRelease(
  application: {
    readonly status: ApplicationStatus;
    readonly bookings: readonly {
      readonly status: BookingStatus;
      readonly acceptedAt: Date | null;
      readonly cancelledAt: Date | null;
    }[];
  },
  releasedAt: Date,
): { readonly status: ConversationStatus; readonly open: boolean } | null {
  const latest = application.bookings[0] ?? null;
  const offerEnded =
    latest?.status === "CANCELLED" &&
    latest.cancelledAt?.getTime() === releasedAt.getTime();
  if (application.status !== "WITHDRAWN" && !offerEnded) return null;
  return deriveConversation(application.status, latest);
}

/**
 * The erase job's last word on the hold: the markers go (the rows are now
 * history, wound down by closeAccountActivity or kept as they are).
 */
export async function clearAccountHold(
  tx: Prisma.TransactionClient,
  parties: AccountParties,
): Promise<void> {
  const party = partyWhere(parties);
  if (party.length === 0) return;
  await tx.booking.updateMany({
    where: { heldAt: { not: null }, OR: party },
    data: { heldAt: null },
  });
  await tx.thread.updateMany({
    where: {
      heldAt: { not: null },
      OR: party as Prisma.ThreadWhereInput[],
    },
    data: { heldAt: null, heldFromStatus: null },
  });
  if (parties.producerId) {
    await tx.project.updateMany({
      where: { producerId: parties.producerId, heldAt: { not: null } },
      data: { heldAt: null, heldFromStatus: null },
    });
    await tx.role.updateMany({
      where: {
        heldAt: { not: null },
        project: { producerId: parties.producerId },
      },
      data: { heldAt: null },
    });
  }
  if (parties.talentId) {
    await tx.application.updateMany({
      where: { talentId: parties.talentId, heldAt: { not: null } },
      data: { heldAt: null },
    });
  }
}
