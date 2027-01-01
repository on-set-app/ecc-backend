import {
  BookingAttentionReasons,
  type ApplicationStatusChangedPayload,
  type BookingEventPayload,
} from "@shared";

import type { Prisma } from "@prisma/client";

// =============================================================================
// Account closure cascade (QA 2026-11-02).
// -----------------------------------------------------------------------------
// "Delete my account" locks the account (decision H). Before this cascade the
// lock was all it did, so a deleted producer's calls stayed live and kept
// taking applications, open offers stayed acceptable, and the other side of
// an ACCEPTED booking kept messaging into a void.
//
// Runs inside the caller's transaction, so the lock and the wind-down land
// together or not at all. Returns the payloads of the events the caller
// emits AFTER commit, so the other side is told through the ordinary
// notification and narration paths:
//
//   producer → PUBLISHED / PENDING_REVIEW projects CLOSED (roles closed),
//              ISSUED offers CANCELLED (talent notified).
//   talent   → ISSUED offers CANCELLED, SUBMITTED / SHORTLISTED applications
//              WITHDRAWN (producer notified).
//   both     → ACCEPTED bookings queued for an admin (BookingAttention), not
//              cancelled; every open thread closed.
//
// Nothing here is undone by an admin restore: the account comes back, the
// cancelled offers and withdrawn applications stay as history.
//
// Update 5: deletion no longer runs this. It puts the same rows ON HOLD
// (account-hold.ts). At day 7 the release (account-release.service.ts) ends
// the held offers and applications through cancelIssuedOffers and
// withdrawOpenApplications below, and this whole wind-down runs at the erase
// (account-erasure.service.ts, day 30), once the account can no longer come
// back: by then the offers and applications are already ended, so it tells
// nobody twice.
// =============================================================================

export interface ClosureEvents {
  readonly bookingsCancelled: readonly BookingEventPayload[];
  readonly applicationsWithdrawn: readonly ApplicationStatusChangedPayload[];
}

const OPEN_APPLICATION_STATUSES = ["SUBMITTED", "SHORTLISTED"] as const;
const LIVE_PROJECT_STATUSES = ["PUBLISHED", "PENDING_REVIEW"] as const;

const BOOKING_CONTEXT = {
  role: { select: { title: true, project: { select: { title: true } } } },
  talent: { select: { displayName: true, userId: true } },
  producer: { select: { companyName: true, userId: true } },
} as const;

export async function closeAccountActivity(
  tx: Prisma.TransactionClient,
  args: {
    readonly userId: string;
    readonly talentId: string | null;
    readonly producerId: string | null;
    readonly now: Date;
  },
): Promise<ClosureEvents> {
  const { talentId, producerId, now } = args;
  const party: Prisma.BookingWhereInput[] = [];
  if (talentId) party.push({ talentId });
  if (producerId) party.push({ producerId });
  if (party.length === 0) {
    return { bookingsCancelled: [], applicationsWithdrawn: [] };
  }

  // --- Offers: cancel what is still open -----------------------------------
  const bookingsCancelled = await cancelIssuedOffers(
    tx,
    { talentId, producerId },
    now,
  );

  // --- Confirmed days: flag, never cancel silently -------------------------
  const accepted = await tx.booking.findMany({
    where: { status: "ACCEPTED", OR: party },
    select: { id: true },
  });
  if (accepted.length > 0) {
    // skipDuplicates: a booking already queued (e.g. the other side deleted
    // first) keeps its original flag.
    await tx.bookingAttention.createMany({
      data: accepted.map((b) => ({
        bookingId: b.id,
        reason: BookingAttentionReasons.AccountDeleted,
        userId: args.userId,
        createdAt: now,
      })),
      skipDuplicates: true,
    });
  }

  // --- Conversations -------------------------------------------------------
  await tx.thread.updateMany({
    where: { closedAt: null, OR: party as Prisma.ThreadWhereInput[] },
    data: { closedAt: now, conversationStatus: "ARCHIVED" },
  });

  // --- Producer: take the calls down ---------------------------------------
  if (producerId) {
    const projects = await tx.project.findMany({
      where: {
        producerId,
        deletedAt: null,
        status: { in: [...LIVE_PROJECT_STATUSES] },
      },
      select: { id: true },
    });
    const projectIds = projects.map((p) => p.id);
    if (projectIds.length > 0) {
      await tx.project.updateMany({
        where: { id: { in: projectIds } },
        // UX phase B3b: archivedAt is cleared on every way out of the drafts
        // (an archive can land between the read above and this write).
        data: { status: "CLOSED", closedAt: now, archivedAt: null },
      });
      await tx.role.updateMany({
        where: { projectId: { in: projectIds }, closedAt: null },
        data: { closedAt: now },
      });
    }

    // UX phase B6: leave every team, close this producer's own teams and
    // take back the invites still waiting on them.
    await tx.projectMember.deleteMany({
      where: { OR: [{ userId: args.userId }, { project: { producerId } }] },
    });
    // The client links they made on other producers' projects go off with
    // their place on those teams (links on their own projects already read
    // as expired once the account is closed).
    await tx.clientLink.updateMany({
      where: {
        ownerUserId: args.userId,
        disabledAt: null,
        project: { producerId: { not: producerId } },
      },
      data: { disabledAt: now },
    });
    await tx.projectInvite.updateMany({
      where: { project: { producerId }, status: "PENDING" },
      data: { status: "REVOKED", respondedAt: now },
    });
  }

  // --- Talent: withdraw what is still in play ------------------------------
  const withdrawn = talentId
    ? await withdrawOpenApplications(tx, talentId)
    : [];

  return { bookingsCancelled, applicationsWithdrawn: withdrawn };
}

/**
 * Cancel the ISSUED offers of either party that match `where` (all of them
 * by default). Returns the BookingCancelled payloads to emit after commit:
 * the talent hears about a cancelled offer only when the PRODUCER left — a
 * talent who deleted their own account needs no notice, and the producer
 * learns through the withdrawal.
 */
export async function cancelIssuedOffers(
  tx: Prisma.TransactionClient,
  parties: {
    readonly talentId: string | null;
    readonly producerId: string | null;
  },
  now: Date,
  where: Prisma.BookingWhereInput = {},
): Promise<BookingEventPayload[]> {
  const { talentId, producerId } = parties;
  const party: Prisma.BookingWhereInput[] = [];
  if (talentId) party.push({ talentId });
  if (producerId) party.push({ producerId });
  if (party.length === 0) return [];
  const issued = await tx.booking.findMany({
    where: { ...where, status: "ISSUED", OR: party },
    include: BOOKING_CONTEXT,
  });
  if (issued.length === 0) return [];
  await tx.booking.updateMany({
    where: { id: { in: issued.map((b) => b.id) }, status: "ISSUED" },
    // Neither side's own cancel: reads as such to both (cancelledByViewer).
    // Update 5: an offer on hold is ended too, so the marker goes.
    data: {
      status: "CANCELLED",
      cancelledAt: now,
      cancelReasonCode: "SYSTEM",
      heldAt: null,
    },
  });
  if (!producerId) return [];
  return issued
    .filter((b) => b.producerId === producerId)
    .map((b) => ({
      bookingId: b.id,
      applicationId: b.applicationId,
      roleId: b.roleId,
      talentId: b.talentId,
      producerId: b.producerId,
      recipientUserId: b.talent.userId,
      roleTitle: b.role.title,
      projectTitle: b.role.project.title,
      producerCompanyName: b.producer.companyName,
      talentDisplayName: b.talent.displayName,
    }));
}

/**
 * Withdraw the talent's SUBMITTED / SHORTLISTED applications that match
 * `where` (all of them by default). Returns the ApplicationWithdrawn
 * payloads to emit after commit (the producer is told).
 */
export async function withdrawOpenApplications(
  tx: Prisma.TransactionClient,
  talentId: string,
  where: Prisma.ApplicationWhereInput = {},
): Promise<ApplicationStatusChangedPayload[]> {
  const open = await tx.application.findMany({
    where: {
      ...where,
      talentId,
      status: { in: [...OPEN_APPLICATION_STATUSES] },
    },
    include: {
      talent: { select: { displayName: true, userId: true } },
      role: {
        select: {
          id: true,
          title: true,
          project: {
            select: {
              title: true,
              producer: {
                select: { id: true, companyName: true, userId: true },
              },
            },
          },
        },
      },
    },
  });
  if (open.length === 0) return [];
  await tx.application.updateMany({
    where: {
      id: { in: open.map((a) => a.id) },
      status: { in: [...OPEN_APPLICATION_STATUSES] },
    },
    // Update 5: an application on hold is ended too, so the marker goes.
    data: { status: "WITHDRAWN", heldAt: null },
  });
  return open.map((a) => {
    const producer = a.role.project.producer;
    return {
      applicationId: a.id,
      roleId: a.role.id,
      talentId: a.talentId,
      producerId: producer.id,
      talentUserId: a.talent.userId,
      producerUserId: producer.userId,
      recipientUserId: producer.userId,
      roleTitle: a.role.title,
      projectTitle: a.role.project.title,
      producerCompanyName: producer.companyName,
      talentDisplayName: a.talent.displayName,
    };
  });
}
