import { Injectable } from "@nestjs/common";
import type {
  Application,
  ApplicationStatus,
  BookingStatus,
  PayStatus,
  Prisma,
  RoleAgeGroup,
  TalentProfile,
} from "@prisma/client";

import { shootEndCutoff } from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";
import {
  recordActionConsents,
  type ConsentWrite,
} from "../consent/consent-write";
import { lockTalentRow, syncReadyTabs } from "../talent/helpers/readiness";

import { cancelBookingInTx } from "./booking-cancel";
import { assertBookingOpen, type BookingPair } from "./booking-closed";
import type { BookingWithEmbeds } from "./booking.mapper";

// Statuses that count as "this booking is still in motion" for the unique-
// active guard. ISSUED = waiting for talent, ACCEPTED = green-lit. Any of
// these means the producer can't issue a new booking for the same (role,
// talent) pair without first cancelling.
export const ACTIVE_BOOKING_STATUSES: readonly BookingStatus[] = [
  "ISSUED",
  "ACCEPTED",
] as const;

// Statuses that occupy one of the role's headcount seats.
export const FILLED_BOOKING_STATUSES: readonly BookingStatus[] = [
  "ACCEPTED",
  "COMPLETED",
] as const;

export type AcceptOutcome =
  | { readonly kind: "OK"; readonly booking: BookingWithEmbeds }
  | { readonly kind: "ROLE_FULL" }
  | { readonly kind: "APPLICATION_NOT_BOOKABLE" }
  | { readonly kind: "STALE" };

/** Internal: aborts an accept transaction whose booking moved underneath it. */
class StaleBookingTransition extends Error {}

export interface ListForActorFilter {
  readonly statuses: readonly BookingStatus[];
  readonly cursorId?: string;
  readonly limit: number;
  // Producer-only filter: scope to a single project.
  readonly projectId?: string;
}

// Minimal application+role+project shape used by BookingService.issue to
// validate the source application without re-loading the full record.
export interface ApplicationForBookingPreflight {
  readonly id: string;
  readonly status: Application["status"];
  /** Update 5: on hold while its talent's account is deleted. */
  readonly heldAt: Date | null;
  readonly roleId: string;
  readonly talentId: string;
  /**
   * For the BOOKING_CLOSED check (booking-closed.ts) and, UX phase B7, the
   * age-group rule (minor-reach.ts).
   */
  readonly talent: Pick<
    TalentProfile,
    "isMinor" | "dob" | "guardianSetupAt" | "guardianConsentStatus"
  > & { readonly blockedProducers: readonly string[] };
  readonly role: {
    readonly id: string;
    readonly closedAt: Date | null;
    readonly payStatus: PayStatus;
    readonly payAmountEgp: number | null;
    // UX phase B7: roles for guardian-managed minors.
    readonly ageGroup: RoleAgeGroup | null;
    readonly project: {
      readonly id: string;
      readonly status: Application["status"] | string;
      readonly producerId: string;
      /** UX phase B8: the latest day an offer's replyBy may name. */
      readonly shootStart: Date | null;
    };
  };
}

@Injectable()
export class BookingRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  /**
   * Find by id with every embed any caller needs (role+project, talent
   * +media for primary photo, producer for verified tag). One query.
   */
  findById(id: string): Promise<BookingWithEmbeds | null> {
    return this.prisma.booking.findUnique({
      where: { id },
      include: this.fullInclude,
    });
  }

  /**
   * Preflight read for the issue path. Pulls the source application with
   * the role + project + producerId — service uses this to assert
   * ownership and freeze the pay snapshot in one round trip.
   */
  findApplicationForIssue(
    applicationId: string,
  ): Promise<ApplicationForBookingPreflight | null> {
    return this.prisma.application.findUnique({
      where: { id: applicationId },
      select: {
        id: true,
        status: true,
        heldAt: true,
        roleId: true,
        talentId: true,
        talent: {
          select: {
            blockedProducers: true,
            isMinor: true,
            dob: true,
            guardianSetupAt: true,
            guardianConsentStatus: true,
          },
        },
        role: {
          select: {
            id: true,
            closedAt: true,
            payStatus: true,
            payAmountEgp: true,
            ageGroup: true,
            project: {
              select: {
                id: true,
                status: true,
                producerId: true,
                shootStart: true,
              },
            },
          },
        },
      },
    });
  }

  /**
   * Active-booking guard: is there an ISSUED or ACCEPTED booking already
   * in flight for this (role, talent) pair? Used by the issue path to
   * prevent duplicate offers without resorting to a partial unique index.
   */
  findActiveByRoleAndTalent(
    roleId: string,
    talentId: string,
  ): Promise<{ id: string; status: BookingStatus } | null> {
    return this.prisma.booking.findFirst({
      where: {
        roleId,
        talentId,
        status: { in: [...ACTIVE_BOOKING_STATUSES] },
      },
      select: { id: true, status: true },
    });
  }

  /**
   * Latest booking for an application (by `issuedAt` desc) — the source
   * read for MessagingService's thread-detail offer card. Same
   * `fullInclude` shape as every other read so `toBookingView` works
   * unmodified.
   */
  findLatestForApplication(
    applicationId: string,
  ): Promise<BookingWithEmbeds | null> {
    return this.prisma.booking.findFirst({
      where: { applicationId },
      orderBy: { issuedAt: "desc" },
      include: this.fullInclude,
    });
  }

  /**
   * UX phase B3b: the account phone behind each producer profile, for the
   * talent's reads of their ACCEPTED bookings (canRevealProducerPhone).
   */
  async findProducerPhones(
    producerIds: readonly string[],
  ): Promise<Map<string, string | null>> {
    if (producerIds.length === 0) return new Map();
    const rows = await this.prisma.producerProfile.findMany({
      where: { id: { in: [...new Set(producerIds)] } },
      select: { id: true, user: { select: { phone: true } } },
    });
    return new Map(rows.map((row) => [row.id, row.user.phone]));
  }

  // ---------------------------------------------------------------------------
  // Lists
  // ---------------------------------------------------------------------------

  listForTalent(
    talentId: string,
    filter: ListForActorFilter,
  ): Promise<BookingWithEmbeds[]> {
    return this.prisma.booking.findMany({
      where: {
        talentId,
        // Update 5: an offer on hold (its producer deleted their account
        // this week) is not listed until it comes back.
        heldAt: null,
        ...(filter.statuses.length > 0
          ? { status: { in: [...filter.statuses] } }
          : {}),
      },
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
      include: this.fullInclude,
    });
  }

  listForProducer(
    // UX phase B6: the producer's own bookings, or those and the bookings of
    // the projects they are a team member of.
    scope: Prisma.BookingWhereInput,
    filter: ListForActorFilter,
  ): Promise<BookingWithEmbeds[]> {
    return this.prisma.booking.findMany({
      where: {
        AND: [
          scope,
          {
            // Update 5: nor is one whose talent deleted their account.
            heldAt: null,
            ...(filter.statuses.length > 0
              ? { status: { in: [...filter.statuses] } }
              : {}),
            ...(filter.projectId
              ? { role: { projectId: filter.projectId } }
              : {}),
          },
        ],
      },
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
      include: this.fullInclude,
    });
  }

  // ---------------------------------------------------------------------------
  // Writes (transactional)
  // ---------------------------------------------------------------------------

  /**
   * Issue a booking. The application is locked and re-checked inside the
   * transaction, so an offer can never be made on an application that a
   * concurrent withdraw/reject/unshortlist just moved off the shortlist.
   *
   * Two parallel issues on one application are settled by the partial
   * unique index `Booking_applicationId_active_key` (one ISSUED/ACCEPTED
   * row per application); the loser's P2002 surfaces to the service.
   *
   * Returns null when the application is no longer SHORTLISTED; throws
   * BOOKING_CLOSED when the talent has blocked the producer (checked under
   * the lock, so an offer racing a block lands before it or is refused).
   *
   * UX phase B5: the send-offer screen's tick is stored in the same
   * transaction, against the new booking; a refused or failed issue stores
   * nothing.
   */
  async issueInTransaction(
    applicationId: string,
    data: Prisma.BookingCreateWithoutApplicationInput,
    pair: BookingPair,
    consents: ConsentWrite,
  ): Promise<BookingWithEmbeds | null> {
    return this.prisma.$transaction(async (tx) => {
      const status = await this.lockApplication(tx, applicationId);
      await assertBookingOpen(tx, pair);
      if (status !== "SHORTLISTED") return null;
      const created = await tx.booking.create({
        data: {
          ...data,
          application: { connect: { id: applicationId } },
        },
        include: this.fullInclude,
      });
      await recordActionConsents(tx, consents, {
        type: "BOOKING",
        id: created.id,
      });
      return created;
    });
  }

  /**
   * Talent accepts: Booking ISSUED → ACCEPTED + Application SHORTLISTED →
   * BOOKED, atomically and status-guarded.
   *
   * Lock order is Role → Application → Booking, the order every transition
   * here and in ApplicationRepository takes, so two transitions on the same
   * rows queue rather than deadlock. The role row lock serialises accepts
   * across the role, which is what makes the headcount check hold. The
   * Application lock is taken up front for the BOOKING_CLOSED check: a block
   * locks the pair's Application rows, so an accept racing a block either
   * lands first (and the block then cancels it) or is refused.
   */
  async acceptInTransaction(
    bookingId: string,
    applicationId: string,
    roleId: string,
    pair: BookingPair,
  ): Promise<AcceptOutcome> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const headcount = await this.lockRole(tx, roleId);
        await this.lockApplication(tx, applicationId);
        await assertBookingOpen(tx, pair);
        // A double-tap queued behind its own first accept: report the stale
        // transition, not the full role that the first tap just filled.
        const current = await tx.booking.findUnique({
          where: { id: bookingId },
          select: { status: true },
        });
        if (current?.status !== "ISSUED") return { kind: "STALE" } as const;

        const taken = await tx.booking.count({
          where: { roleId, status: { in: [...FILLED_BOOKING_STATUSES] } },
        });
        if (taken >= headcount) return { kind: "ROLE_FULL" } as const;

        const app = await tx.application.updateMany({
          where: { id: applicationId, status: "SHORTLISTED" },
          data: { status: "BOOKED" },
        });
        if (app.count === 0) {
          return { kind: "APPLICATION_NOT_BOOKABLE" } as const;
        }
        const moved = await tx.booking.updateMany({
          where: { id: bookingId, status: "ISSUED" },
          data: { status: "ACCEPTED", acceptedAt: new Date() },
        });
        // Throwing rolls the application write back with it.
        if (moved.count === 0) throw new StaleBookingTransition();
        const booking = await tx.booking.findUniqueOrThrow({
          where: { id: bookingId },
          include: this.fullInclude,
        });
        return { kind: "OK", booking } as const;
      });
    } catch (err) {
      if (err instanceof StaleBookingTransition) return { kind: "STALE" };
      throw err;
    }
  }

  /**
   * ON-SET Phase 6: record the talent's paid-on-time answer and bump the
   * producer's cached counters in one transaction.
   *
   * The `paidOnTime: null` guard in the WHERE clause is the real write-once
   * enforcement — the service's read-then-check is racy on its own, and two
   * concurrent submits would otherwise double-count the aggregate. If the
   * guard matches nothing, `update` throws and the counters never move.
   */
  async attestPaymentInTransaction(
    bookingId: string,
    applicationId: string,
    pair: BookingPair,
    paidOnTime: boolean,
  ): Promise<BookingWithEmbeds> {
    const { producerId } = pair;
    return this.prisma.$transaction(async (tx) => {
      await this.lockApplication(tx, applicationId);
      await assertBookingOpen(tx, pair);
      const updated = await tx.booking.update({
        where: { id: bookingId, paidOnTime: null },
        data: { paidOnTime, paidOnTimeAt: new Date() },
        include: this.fullInclude,
      });
      await tx.producerProfile.update({
        where: { id: producerId },
        data: {
          paidAttestationCount: { increment: 1 },
          // Only the numerator moves on a "yes"; the denominator always does.
          ...(paidOnTime ? { paidOnTimeCount: { increment: 1 } } : {}),
        },
      });
      return updated;
    });
  }

  /**
   * Talent declines: Booking ISSUED → DECLINED. Application stays
   * SHORTLISTED so the producer can pick another candidate. The decline
   * counter on Application bumps so future producers see "this talent has
   * declined N bookings" as a soft signal; once per decline, because the
   * write is guarded on ISSUED.
   *
   * Returns null when the booking was no longer ISSUED.
   */
  async declineInTransaction(
    bookingId: string,
    applicationId: string,
    declineReason: string | null,
    pair: BookingPair,
  ): Promise<BookingWithEmbeds | null> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockApplication(tx, applicationId);
      await assertBookingOpen(tx, pair);
      const moved = await tx.booking.updateMany({
        where: { id: bookingId, status: "ISSUED" },
        data: {
          status: "DECLINED",
          declinedAt: new Date(),
          declineReason,
        },
      });
      if (moved.count === 0) return null;
      await tx.application.update({
        where: { id: applicationId },
        data: { declinedBookingCount: { increment: 1 } },
      });
      return tx.booking.findUniqueOrThrow({
        where: { id: bookingId },
        include: this.fullInclude,
      });
    });
  }

  /**
   * Producer cancels (legal from ISSUED or ACCEPTED). Booking → CANCELLED,
   * guarded on the status the service read, so a cancel that raced an
   * accept fails instead of cancelling a booking it never saw accepted.
   * Application reverts BOOKED → SHORTLISTED when the booking had been
   * accepted. cancelledBookingCount++ on the application gives the producer
   * "previously cancelled X times" UX. The write is cancelBookingInTx, the
   * one a block's cancel makes too.
   *
   * Returns null when the booking was no longer in `expectedStatus`.
   */
  async cancelInTransaction(
    bookingId: string,
    applicationId: string,
    expectedStatus: BookingStatus,
    cancellationReason: string | null,
    pair: BookingPair,
  ): Promise<BookingWithEmbeds | null> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockApplication(tx, applicationId);
      await assertBookingOpen(tx, pair);
      const moved = await cancelBookingInTx(tx, {
        bookingId,
        applicationId,
        expectedStatus,
        cancellationReason,
        cancelReasonCode: "PRODUCER",
        now: new Date(),
      });
      if (!moved) return null;
      return tx.booking.findUniqueOrThrow({
        where: { id: bookingId },
        include: this.fullInclude,
      });
    });
  }

  /**
   * Auto-complete sweep: find ACCEPTED bookings whose project shoot has
   * been over for at least `graceWindowDays`. Bookings on projects without
   * a `shootEnd` are skipped — those are open-ended gigs that require
   * manual completion.
   */
  async findEligibleForAutoComplete(
    graceWindowDays: number,
  ): Promise<BookingWithEmbeds[]> {
    // Whole Cairo days counted from the END of the last shoot day.
    const cutoff = shootEndCutoff(new Date(), graceWindowDays);
    return this.prisma.booking.findMany({
      where: {
        status: "ACCEPTED",
        role: {
          project: {
            shootEnd: { not: null, lt: cutoff },
            // Don't auto-complete bookings on soft-deleted projects.
            deletedAt: null,
          },
        },
      },
      include: this.fullInclude,
    });
  }

  /**
   * Producer marks complete after the shoot. ACCEPTED → COMPLETED. Application
   * stays BOOKED (it is the source-of-truth for the talent's "I worked this"
   * paper trail; future ratings hang off it). Throws BOOKING_CLOSED while the
   * pair is blocked (the auto-complete sweep skips those).
   *
   * Talent profile phase (B4): the completed booking is an On-Set credit, a
   * readiness input, so the talent's ready tabs are recomputed here. That
   * writes the talent row, so its lock comes FIRST — the order a block takes
   * (talent row, then the pair's Application rows) — never after the
   * Application lock, which could deadlock against a block of the pair.
   */
  async completeInTransaction(
    bookingId: string,
    applicationId: string,
    pair: BookingPair,
  ): Promise<BookingWithEmbeds | null> {
    return this.prisma.$transaction(async (tx) => {
      await lockTalentRow(tx, pair.talentId);
      await this.lockApplication(tx, applicationId);
      await assertBookingOpen(tx, pair);
      const moved = await tx.booking.updateMany({
        where: { id: bookingId, status: "ACCEPTED" },
        data: { status: "COMPLETED", completedAt: new Date() },
      });
      if (moved.count === 0) return null;
      await syncReadyTabs(tx, pair.talentId);
      return tx.booking.findUniqueOrThrow({
        where: { id: bookingId },
        include: this.fullInclude,
      });
    });
  }

  /**
   * UX phase B8: stamp one of the talent's own columns (attendance
   * confirmed, shoot done) on an ACCEPTED booking, once. The status does not
   * move. Under the Application lock and the BOOKING_CLOSED check, like every
   * talent action. A repeat (or a parallel twin) keeps the first time.
   *
   * Returns the booking once the column is set (now, or by a parallel
   * twin), or null when it left ACCEPTED unstamped since the service read it.
   */
  async stampTalentSideInTransaction(
    bookingId: string,
    applicationId: string,
    pair: BookingPair,
    column: "talentAttendanceConfirmedAt" | "talentCompletedAt",
  ): Promise<BookingWithEmbeds | null> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockApplication(tx, applicationId);
      await assertBookingOpen(tx, pair);
      await tx.booking.updateMany({
        where: { id: bookingId, status: "ACCEPTED", [column]: null },
        data: { [column]: new Date() },
      });
      const booking = await tx.booking.findUniqueOrThrow({
        where: { id: bookingId },
        include: this.fullInclude,
      });
      return booking[column] !== null ? booking : null;
    });
  }

  /**
   * Bookings and messages phase: write the shoot plan (call time, prep
   * notes) of an ACCEPTED booking; a key left undefined is not touched. The
   * status does not move. Under the Application lock and the BOOKING_CLOSED
   * check, like every booking action.
   *
   * Returns the booking, or null when it left ACCEPTED since the service
   * read it.
   */
  async updateShootPlanInTransaction(
    bookingId: string,
    applicationId: string,
    pair: BookingPair,
    plan: { callTime?: Date | null; prepNotes?: string | null },
  ): Promise<BookingWithEmbeds | null> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockApplication(tx, applicationId);
      await assertBookingOpen(tx, pair);
      const moved = await tx.booking.updateMany({
        where: { id: bookingId, status: "ACCEPTED" },
        data: plan,
      });
      if (moved.count === 0) return null;
      return tx.booking.findUniqueOrThrow({
        where: { id: bookingId },
        include: this.fullInclude,
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Row locks. Every transition takes them in the order Role → Application
  // → Booking (ApplicationRepository.transition too), so concurrent
  // transitions on the same rows wait for each other instead of deadlocking.
  // ---------------------------------------------------------------------------

  /** Lock the application row; returns its current status (null if gone). */
  private async lockApplication(
    tx: Prisma.TransactionClient,
    applicationId: string,
  ): Promise<ApplicationStatus | null> {
    const rows = await tx.$queryRaw<{ status: ApplicationStatus }[]>`
      SELECT "status" FROM "Application" WHERE "id" = ${applicationId} FOR UPDATE`;
    return rows[0]?.status ?? null;
  }

  /** Lock the role row; returns its headcount (0 if gone, which reads as full). */
  private async lockRole(
    tx: Prisma.TransactionClient,
    roleId: string,
  ): Promise<number> {
    const rows = await tx.$queryRaw<{ headcount: number }[]>`
      SELECT "headcount" FROM "Role" WHERE "id" = ${roleId} FOR UPDATE`;
    return rows[0]?.headcount ?? 0;
  }

  // ---------------------------------------------------------------------------
  // Shared include — single source of truth so every read returns the same
  // shape and the mapper's BookingWithEmbeds type holds.
  // ---------------------------------------------------------------------------

  private readonly fullInclude = {
    role: { include: { project: true } },
    talent: { include: { mediaAssets: true } },
    producer: true,
    // Bookings and messages phase: the thread id for BookingView.threadId.
    application: { select: { thread: { select: { id: true } } } },
  } as const;
}
