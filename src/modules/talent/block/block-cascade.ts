import { Prisma, type ApplicationStatus } from "@prisma/client";

import { cancelBookingInTx } from "../../booking/booking-cancel";
import { closeOpenThreadsBetween } from "../../messaging/thread-closure";

import { bookingsABlockCancels } from "./block-bookings";

// =============================================================================
// Block cascade (round 4 set 3, decision 7; SET3-CONTRACT §4.2).
// -----------------------------------------------------------------------------
// Runs inside the block's transaction, on every block (with or without a
// reason, first or repeat), so it lands with the block row or not at all:
//
//   offers        ISSUED bookings from the producer        → DECLINED
//   bookings      ACCEPTED ones whose shoot has not ended   → CANCELLED,
//                 cancelReasonCode BLOCKED (block-bookings.ts)
//   applications  SUBMITTED / SHORTLISTED on the producer's
//                 projects (Project.producerId)             → WITHDRAWN
//   tape requests REQUESTED ones from the producer          → DECLINED
//   invitations   PENDING ones from the producer            → DECLINED
//   threads       every open thread between the two         → closed, ARCHIVED
//
// Round 4 simplification 02 (contract open question 1, answered): an ACCEPTED
// booking whose shoot has not ended is cancelled; one whose shoot ended, and
// every COMPLETED one, stays as it is (read only while the block lasts, see
// booking/booking-closed.ts). Their threads close either way. A cancel takes
// its application BOOKED → SHORTLISTED through the producer cancel's own
// write (booking/booking-cancel.ts), so the withdrawal step below then
// withdraws it with the other open applications; it is counted as a
// cancelled booking, not as a withdrawn application. Booking actions check
// the block under the same Application lock (booking-closed.ts).
//
// Each write is the one the ordinary path makes (BookingRepository
// .declineInTransaction, ApplicationRepository.transition, TapeService
// .decline, InvitationRepository.decline, MessagingRepository.closeThread),
// including the side effect on related rows: a declined offer bumps its
// application's declinedBookingCount. Their events are NOT emitted: no
// APPLICATION_WITHDRAWN / BOOKING_DECLINED / BOOKING_CANCELLED / tape or
// invite notice, no thread SYSTEM line. The caller sends, after commit, one
// neutral PRODUCER_BOOKING_CANCELLED per cancelled booking and one neutral
// TALENT_UNAVAILABLE per other affected project instead.
//
// Offers go first: a withdrawal cancels its application's ISSUED offer
// (ApplicationRepository.transition), and a block declines it instead, as
// the talent saying no. With the offers already declined there is nothing
// left for the withdrawal to cancel.
//
// Locks. The repository already holds the talent row, FOR NO KEY UPDATE so
// other transactions' foreign-key checks on talentId still pass (see
// lockTalent). Here the pair's Application rows are locked first, FOR
// UPDATE in id order — the lock BookingRepository and ApplicationRepository
// take first on every offer issue, accept, decline and status change — so
// those queue behind the block, or the block behind them, on the same row.
// Bookings, tape requests, invitations and threads are then written one row
// at a time, each guarded on the status it moves from; only rows that moved
// are counted. Writers that do not lock the Application first (tape and
// invitation answers, thread writes) are single statements. This narrows
// the chance of a deadlock but does not prove there is none. If Postgres
// still aborts the block as a deadlock victim, the whole block rolls back
// and TalentBlockService runs it once more.
//
// Round 4 simplification 02: before the Application rows, their Role rows,
// FOR KEY SHARE in id order. An accept takes Role FOR UPDATE and then the
// Application; the cascade writes one Application row more than once (an
// offer declined or a booking cancelled, then the withdrawal), and Postgres
// re-checks the roleId foreign key on the second write, which needs the
// Role row. Taking the Role first puts the block and the accept in the same
// order (Role, then Application), so one waits for the other instead of the
// two deadlocking: the accept lands and the block then cancels the booking,
// or the block lands and the accept answers BOOKING_CLOSED.
// =============================================================================

/** Statuses a withdrawal leaves from (ApplicationService LEAVABLE). */
const OPEN_APPLICATION_STATUSES: readonly ApplicationStatus[] = [
  "SUBMITTED",
  "SHORTLISTED",
];

export interface AffectedProject {
  readonly projectId: string;
  readonly projectTitle: string;
}

/** An ACCEPTED booking the block cancelled (its shoot had not ended). */
export interface CancelledBooking {
  readonly bookingId: string;
  readonly applicationId: string;
  readonly roleTitle: string;
  readonly projectId: string;
  readonly projectTitle: string;
}

export interface BlockCascadeResult {
  readonly withdrawnApplications: number;
  readonly declinedBookings: number;
  readonly cancelledBookings: readonly CancelledBooking[];
  readonly declinedInvitations: number;
  readonly declinedTapeRequests: number;
  readonly closedThreads: number;
  /**
   * Projects where an offer, application, tape request or invitation moved,
   * in first-seen order. A thread close alone does not count: an ACCEPTED
   * booking stays in force, and "no longer available" would be untrue.
   */
  readonly affectedProjects: readonly AffectedProject[];
}

interface PairArgs {
  readonly talentId: string;
  readonly producerId: string;
  readonly now: Date;
}

const PROJECT_OF_ROLE = {
  role: { select: { project: { select: { id: true, title: true } } } },
} as const;

type WithProject = {
  readonly id: string;
  readonly role: { readonly project: { id: string; title: string } };
};

export async function runBlockCascade(
  tx: Prisma.TransactionClient,
  args: PairArgs,
): Promise<BlockCascadeResult> {
  await lockPairApplications(tx, args);
  const offers = await declineIssuedOffers(tx, args);
  const cancelled = await cancelUpcomingBookings(tx, args);
  const applications = await withdrawOpenApplications(tx, args);
  const tapes = await declineRequestedTapes(tx, args);
  const invitations = await declinePendingInvitations(tx, args);
  const closedThreads = await closeOpenThreadsBetween(
    tx,
    args.talentId,
    args.producerId,
    args.now,
  );
  // A cancelled booking's application was BOOKED, not open, before the block.
  const cancelledApps = new Set(cancelled.map((c) => c.applicationId));
  return {
    withdrawnApplications: applications.filter((a) => !cancelledApps.has(a.id))
      .length,
    declinedBookings: offers.length,
    cancelledBookings: cancelled,
    declinedInvitations: invitations.length,
    declinedTapeRequests: tapes.length,
    closedThreads,
    affectedProjects: distinctProjects([
      ...offers,
      ...applications,
      ...tapes,
      ...invitations,
    ]),
  };
}

/** Every application between the pair, locked in id order, roles first. */
async function lockPairApplications(
  tx: Prisma.TransactionClient,
  { talentId, producerId }: PairArgs,
): Promise<void> {
  await tx.$queryRaw(Prisma.sql`
    SELECT r."id" FROM "Role" r
    JOIN "Project" p ON p."id" = r."projectId"
    WHERE p."producerId" = ${producerId}
      AND EXISTS (
        SELECT 1 FROM "Application" a
        WHERE a."roleId" = r."id" AND a."talentId" = ${talentId}
      )
    ORDER BY r."id"
    FOR KEY SHARE OF r`);
  await tx.$queryRaw(Prisma.sql`
    SELECT a."id" FROM "Application" a
    JOIN "Role" r ON r."id" = a."roleId"
    JOIN "Project" p ON p."id" = r."projectId"
    WHERE a."talentId" = ${talentId} AND p."producerId" = ${producerId}
    ORDER BY a."id"
    FOR UPDATE OF a`);
}

/** Moves each row with its own guarded write; returns the rows that moved. */
async function moveEach<T extends { id: string }>(
  rows: readonly T[],
  move: (id: string) => Promise<{ count: number }>,
): Promise<T[]> {
  const moved: T[] = [];
  for (const row of rows) {
    if ((await move(row.id)).count > 0) moved.push(row);
  }
  return moved;
}

async function declineIssuedOffers(
  tx: Prisma.TransactionClient,
  { talentId, producerId, now }: PairArgs,
): Promise<Array<WithProject & { applicationId: string }>> {
  const issued = await tx.booking.findMany({
    where: { talentId, producerId, status: "ISSUED" },
    select: { id: true, applicationId: true, ...PROJECT_OF_ROLE },
  });
  const declined = await moveEach(issued, (id) =>
    tx.booking.updateMany({
      where: { id, status: "ISSUED" },
      data: { status: "DECLINED", declinedAt: now, declineReason: null },
    }),
  );
  // The talent's own decline bumps this counter once per declined offer
  // (BookingRepository.declineInTransaction); a block's decline does too.
  for (const offer of declined) {
    await tx.application.update({
      where: { id: offer.applicationId },
      data: { declinedBookingCount: { increment: 1 } },
    });
  }
  return declined;
}

/**
 * ACCEPTED bookings of the pair whose shoot has not ended → CANCELLED, with
 * the reason as data (BLOCKED) and no free-text reason, through the write a
 * producer's cancel makes (cancelBookingInTx).
 */
async function cancelUpcomingBookings(
  tx: Prisma.TransactionClient,
  { talentId, producerId, now }: PairArgs,
): Promise<CancelledBooking[]> {
  const upcoming = await tx.booking.findMany({
    where: bookingsABlockCancels(talentId, producerId, now),
    select: {
      id: true,
      applicationId: true,
      role: {
        select: { title: true, project: { select: { id: true, title: true } } },
      },
    },
    orderBy: { id: "asc" },
  });
  const cancelled: CancelledBooking[] = [];
  for (const booking of upcoming) {
    const moved = await cancelBookingInTx(tx, {
      bookingId: booking.id,
      applicationId: booking.applicationId,
      expectedStatus: "ACCEPTED",
      cancellationReason: null,
      cancelReasonCode: "BLOCKED",
      now,
    });
    if (!moved) continue;
    cancelled.push({
      bookingId: booking.id,
      applicationId: booking.applicationId,
      roleTitle: booking.role.title,
      projectId: booking.role.project.id,
      projectTitle: booking.role.project.title,
    });
  }
  return cancelled;
}

async function withdrawOpenApplications(
  tx: Prisma.TransactionClient,
  { talentId, producerId }: PairArgs,
): Promise<WithProject[]> {
  const open = await tx.application.findMany({
    where: {
      talentId,
      status: { in: [...OPEN_APPLICATION_STATUSES] },
      role: { project: { producerId } },
    },
    select: { id: true, ...PROJECT_OF_ROLE },
  });
  return moveEach(open, (id) =>
    tx.application.updateMany({
      where: { id, status: { in: [...OPEN_APPLICATION_STATUSES] } },
      data: { status: "WITHDRAWN" },
    }),
  );
}

/**
 * Every REQUESTED tape request between the pair — the withdrawn
 * applications' ones, and any left on an application that was already out
 * of the running, so no open ask survives the block.
 */
async function declineRequestedTapes(
  tx: Prisma.TransactionClient,
  { talentId, producerId, now }: PairArgs,
): Promise<WithProject[]> {
  const requested = await tx.tapeRequest.findMany({
    where: { talentId, producerId, status: "REQUESTED" },
    select: { id: true, application: { select: PROJECT_OF_ROLE } },
  });
  const rows = requested.map((t) => ({ id: t.id, role: t.application.role }));
  return moveEach(rows, (id) =>
    tx.tapeRequest.updateMany({
      where: { id, status: "REQUESTED" },
      data: { status: "DECLINED", declinedAt: now, declineReason: null },
    }),
  );
}

async function declinePendingInvitations(
  tx: Prisma.TransactionClient,
  { talentId, producerId, now }: PairArgs,
): Promise<WithProject[]> {
  const pending = await tx.invitation.findMany({
    where: { talentId, producerId, status: "PENDING" },
    select: { id: true, ...PROJECT_OF_ROLE },
  });
  return moveEach(pending, (id) =>
    tx.invitation.updateMany({
      where: { id, status: "PENDING" },
      data: { status: "DECLINED", respondedAt: now },
    }),
  );
}

function distinctProjects(rows: readonly WithProject[]): AffectedProject[] {
  const byId = new Map<string, AffectedProject>();
  for (const { role } of rows) {
    if (!byId.has(role.project.id)) {
      byId.set(role.project.id, {
        projectId: role.project.id,
        projectTitle: role.project.title,
      });
    }
  }
  return [...byId.values()];
}
