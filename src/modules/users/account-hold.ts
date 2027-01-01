import { ACCOUNT_RESTORE_WINDOW_DAYS, BookingAttentionReasons } from "@shared";

import type { ConversationStatus, Prisma, ProjectStatus } from "@prisma/client";

// =============================================================================
// Update 5: the week between "delete my account" and the erase.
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
// (a restore would otherwise have to un-tell them). The erase tells them
// through the ordinary withdrawal and cancellation paths.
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
 * Undo holdAccountActivity for the deletion at `lockedAt`: only the rows
 * stamped with that very instant come back. Runs inside the caller's
 * transaction.
 *
 * A thread stays closed if, meanwhile, its talent blocked its producer (a
 * block closes their conversations; the hold must not reopen one). An offer
 * or a thread whose other party is deleted too stays held, re-stamped with
 * that party's deletion instant.
 */
export async function releaseAccountHold(
  tx: Prisma.TransactionClient,
  parties: AccountParties,
  lockedAt: Date,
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
    },
  });
  for (const thread of threads) {
    const other =
      thread.talentId === parties.talentId
        ? thread.producer.user.deletedAt
        : thread.talent.user.deletedAt;
    if (other) {
      // The other party is deleted too: still closed, now held for them.
      await tx.thread.updateMany({
        where: { id: thread.id, heldAt: lockedAt },
        data: { heldAt: other },
      });
      continue;
    }
    const blocked = thread.talent.blockedProducers.includes(thread.producerId);
    await tx.thread.updateMany({
      where: { id: thread.id, heldAt: lockedAt },
      data: blocked
        ? { heldAt: null, heldFromStatus: null }
        : {
            closedAt: null,
            heldAt: null,
            heldFromStatus: null,
            conversationStatus: thread.heldFromStatus ?? "PENDING",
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
