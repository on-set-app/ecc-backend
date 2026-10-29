import { Injectable } from "@nestjs/common";
import type {
  Application,
  BookingStatus,
  PayStatus,
  Prisma,
} from "@prisma/client";

import { shootEndCutoff } from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";

import type { BookingWithEmbeds } from "./booking.mapper";

// Statuses that count as "this booking is still in motion" for the unique-
// active guard. ISSUED = waiting for talent, ACCEPTED = green-lit. Any of
// these means the producer can't issue a new booking for the same (role,
// talent) pair without first cancelling.
export const ACTIVE_BOOKING_STATUSES: readonly BookingStatus[] = [
  "ISSUED",
  "ACCEPTED",
] as const;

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
  readonly roleId: string;
  readonly talentId: string;
  readonly role: {
    readonly id: string;
    readonly closedAt: Date | null;
    readonly payStatus: PayStatus;
    readonly payAmountEgp: number | null;
    readonly project: {
      readonly id: string;
      readonly status: Application["status"] | string;
      readonly producerId: string;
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
        roleId: true,
        talentId: true,
        role: {
          select: {
            id: true,
            closedAt: true,
            payStatus: true,
            payAmountEgp: true,
            project: {
              select: { id: true, status: true, producerId: true },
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
    producerId: string,
    filter: ListForActorFilter,
  ): Promise<BookingWithEmbeds[]> {
    return this.prisma.booking.findMany({
      where: {
        producerId,
        ...(filter.statuses.length > 0
          ? { status: { in: [...filter.statuses] } }
          : {}),
        ...(filter.projectId ? { role: { projectId: filter.projectId } } : {}),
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
   * Issue a booking + leave the application status untouched (stays
   * SHORTLISTED until the talent accepts). One transaction so the booking
   * insert and any application counter bumps land atomically.
   */
  async issueInTransaction(
    applicationId: string,
    data: Prisma.BookingCreateWithoutApplicationInput,
  ): Promise<BookingWithEmbeds> {
    return this.prisma.$transaction(async (tx) => {
      return tx.booking.create({
        data: {
          ...data,
          application: { connect: { id: applicationId } },
        },
        include: this.fullInclude,
      });
    });
  }

  /**
   * Talent accepts: bumps Booking → ACCEPTED + Application → BOOKED in one
   * tx. The two-row update is atomic; either both move or neither moves.
   */
  async acceptInTransaction(
    bookingId: string,
    applicationId: string,
  ): Promise<BookingWithEmbeds> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.booking.update({
        where: { id: bookingId },
        data: { status: "ACCEPTED", acceptedAt: new Date() },
        include: this.fullInclude,
      });
      await tx.application.update({
        where: { id: applicationId },
        data: { status: "BOOKED" },
      });
      return updated;
    });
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
    producerId: string,
    paidOnTime: boolean,
  ): Promise<BookingWithEmbeds> {
    return this.prisma.$transaction(async (tx) => {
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
   * Talent declines: Booking → DECLINED. Application stays SHORTLISTED so
   * the producer can re-shortlist or pick another candidate. The decline
   * counter on Application bumps so future producers see "this talent
   * has declined N bookings" as a soft signal.
   */
  async declineInTransaction(
    bookingId: string,
    applicationId: string,
    declineReason: string | null,
  ): Promise<BookingWithEmbeds> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.booking.update({
        where: { id: bookingId },
        data: {
          status: "DECLINED",
          declinedAt: new Date(),
          declineReason,
        },
        include: this.fullInclude,
      });
      await tx.application.update({
        where: { id: applicationId },
        data: { declinedBookingCount: { increment: 1 } },
      });
      return updated;
    });
  }

  /**
   * Producer cancels (legal from ISSUED or ACCEPTED). Booking → CANCELLED,
   * Application reverts: BOOKED → SHORTLISTED if previously accepted, or
   * stays SHORTLISTED if still ISSUED. cancelledBookingCount++ on the
   * application gives the producer "previously cancelled X times" UX.
   */
  async cancelInTransaction(
    bookingId: string,
    applicationId: string,
    revertApplicationToShortlisted: boolean,
    cancellationReason: string | null,
  ): Promise<BookingWithEmbeds> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.booking.update({
        where: { id: bookingId },
        data: {
          status: "CANCELLED",
          cancelledAt: new Date(),
          cancellationReason,
        },
        include: this.fullInclude,
      });
      await tx.application.update({
        where: { id: applicationId },
        data: {
          cancelledBookingCount: { increment: 1 },
          ...(revertApplicationToShortlisted ? { status: "SHORTLISTED" } : {}),
        },
      });
      return updated;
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
   * paper trail; future ratings hang off it).
   */
  async completeInTransaction(bookingId: string): Promise<BookingWithEmbeds> {
    return this.prisma.$transaction(async (tx) => {
      return tx.booking.update({
        where: { id: bookingId },
        data: { status: "COMPLETED", completedAt: new Date() },
        include: this.fullInclude,
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Shared include — single source of truth so every read returns the same
  // shape and the mapper's BookingWithEmbeds type holds.
  // ---------------------------------------------------------------------------

  private readonly fullInclude = {
    role: { include: { project: true } },
    talent: { include: { mediaAssets: true } },
    producer: true,
  } as const;
}
