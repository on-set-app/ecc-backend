import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  ErrorCodes,
  type BookingAttentionList,
  type BookingAttentionListQuery,
  type BookingAttentionReason,
  type BookingAttentionRow,
  type BookingStatus,
  type PayStatus,
} from "@shared";

import { AppError, NotFoundError } from "../../../common/errors/app-error";
import { PrismaService } from "../../../infra/prisma/prisma.service";

export class BookingAttentionResolvedError extends AppError {
  readonly code = ErrorCodes.BOOKING_ATTENTION_RESOLVED;
  readonly status = 409;
}

const PARTY_USER = {
  select: { id: true, phone: true, deletedAt: true },
} as const;

const ATTENTION_INCLUDE = {
  booking: {
    include: {
      role: {
        select: {
          title: true,
          project: {
            select: { id: true, title: true, shootStart: true, shootEnd: true },
          },
        },
      },
      talent: { select: { displayName: true, user: PARTY_USER } },
      producer: { select: { companyName: true, user: PARTY_USER } },
    },
  },
} satisfies Prisma.BookingAttentionInclude;

type AttentionWithBooking = Prisma.BookingAttentionGetPayload<{
  include: typeof ATTENTION_INCLUDE;
}>;

/**
 * Bookings needing attention (QA 2026-11-02): an ACCEPTED booking whose
 * talent or producer deleted their account. Open rows oldest first (the
 * longest-waiting shoot first); resolved rows newest first.
 */
@Injectable()
export class AdminBookingAttentionService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: BookingAttentionListQuery): Promise<BookingAttentionList> {
    const open = query.state === "open";
    const where: Prisma.BookingAttentionWhereInput = {
      resolvedAt: open ? null : { not: null },
    };
    const [rows, total] = await Promise.all([
      this.prisma.bookingAttention.findMany({
        where,
        orderBy: open
          ? [{ createdAt: "asc" }, { id: "asc" }]
          : [{ resolvedAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: ATTENTION_INCLUDE,
      }),
      this.prisma.bookingAttention.count({ where }),
    ]);
    const resolvers = await this.resolverEmails(rows);
    return {
      items: rows.map((row) => toRow(row, resolvers)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Mark handled once; a second resolve (or a race) is 409. */
  async resolve(id: string, adminUserId: string): Promise<BookingAttentionRow> {
    const { count } = await this.prisma.bookingAttention.updateMany({
      where: { id, resolvedAt: null },
      data: { resolvedAt: new Date(), resolvedBy: adminUserId },
    });
    if (count === 0) {
      const exists = await this.prisma.bookingAttention.count({
        where: { id },
      });
      if (!exists) throw new NotFoundError("Booking attention item not found");
      throw new BookingAttentionResolvedError(
        "Already resolved",
        "Another admin already marked this booking as handled.",
      );
    }
    const row = await this.prisma.bookingAttention.findUniqueOrThrow({
      where: { id },
      include: ATTENTION_INCLUDE,
    });
    return toRow(row, await this.resolverEmails([row]));
  }

  private async resolverEmails(
    rows: readonly { resolvedBy: string | null }[],
  ): Promise<Map<string, string | null>> {
    const ids = [
      ...new Set(rows.flatMap((r) => (r.resolvedBy ? [r.resolvedBy] : []))),
    ];
    if (ids.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, email: true },
    });
    return new Map(users.map((u) => [u.id, u.email]));
  }
}

function toRow(
  row: AttentionWithBooking,
  resolvers: ReadonlyMap<string, string | null>,
): BookingAttentionRow {
  const { booking } = row;
  const project = booking.role.project;
  return {
    id: row.id,
    reason: row.reason as BookingAttentionReason,
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolvedBy: row.resolvedBy
      ? { userId: row.resolvedBy, email: resolvers.get(row.resolvedBy) ?? null }
      : null,
    booking: {
      id: booking.id,
      status: booking.status as BookingStatus,
      roleTitle: booking.role.title,
      projectId: project.id,
      projectTitle: project.title,
      shootStart: project.shootStart?.toISOString() ?? null,
      shootEnd: project.shootEnd?.toISOString() ?? null,
      agreedPayStatus: booking.agreedPayStatus as PayStatus,
      agreedPayAmountEgp: booking.agreedPayAmountEgp ?? null,
      talent: {
        userId: booking.talent.user.id,
        name: booking.talent.displayName,
        phone: booking.talent.user.phone,
        deletedAt: booking.talent.user.deletedAt?.toISOString() ?? null,
      },
      producer: {
        userId: booking.producer.user.id,
        name: booking.producer.companyName,
        phone: booking.producer.user.phone,
        deletedAt: booking.producer.user.deletedAt?.toISOString() ?? null,
      },
    },
  };
}
