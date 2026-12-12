import { Injectable } from "@nestjs/common";

import { PrismaService } from "../../infra/prisma/prisma.service";

// =============================================================================
// Availability persistence — ON-SET Phase 8.
// -----------------------------------------------------------------------------
// A read and two writes over TalentUnavailableDay (which has existed since
// Phase 2 with nothing behind it).
//
// Every date here crosses the boundary as a `YYYY-MM-DD` string. The column
// is `@db.Date` — a day, not a moment — and the one place a Date object is
// constructed does so in UTC purely so Prisma writes the date component we
// asked for. See dayToDbDate.
// =============================================================================

/**
 * `YYYY-MM-DD` → the Date Prisma should write into a `@db.Date` column.
 *
 * Midnight UTC, deliberately. Prisma serializes a `@db.Date` value by taking
 * its UTC date component, so any other choice of hour risks the driver
 * emitting the neighbouring day. The value is never read back as an instant —
 * `dbDateToDay` reverses it symmetrically — so this UTC is a storage detail
 * with no timezone meaning.
 */
export function dayToDbDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/** The inverse of dayToDbDate. */
export function dbDateToDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

@Injectable()
export class AvailabilityRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Blocked days inside an inclusive range, ascending.
   *
   * Served by the model's existing `@@unique([talentId, date])`, which is a
   * B-tree on exactly these two columns in exactly this order — the range
   * scan needs no additional index.
   */
  async listDaysInRange(
    talentId: string,
    from: string,
    to: string,
  ): Promise<string[]> {
    const rows = await this.prisma.talentUnavailableDay.findMany({
      where: {
        talentId,
        date: { gte: dayToDbDate(from), lte: dayToDbDate(to) },
      },
      select: { date: true },
      orderBy: { date: "asc" },
    });
    return rows.map((r) => dbDateToDay(r.date));
  }

  /**
   * Block days. Idempotent: re-blocking an already-blocked day is a success.
   *
   * `skipDuplicates` rather than a per-day upsert — there is nothing to
   * update on a row that is only ever present or absent, and one statement
   * beats sixty round-trips for a two-month block.
   */
  async blockDays(talentId: string, days: readonly string[]): Promise<void> {
    if (days.length === 0) return;
    await this.prisma.talentUnavailableDay.createMany({
      data: days.map((day) => ({ talentId, date: dayToDbDate(day) })),
      skipDuplicates: true,
    });
  }

  /** Unblock days. Idempotent: unblocking a free day is a no-op, not a 404. */
  async unblockDays(talentId: string, days: readonly string[]): Promise<void> {
    if (days.length === 0) return;
    await this.prisma.talentUnavailableDay.deleteMany({
      where: { talentId, date: { in: days.map(dayToDbDate) } },
    });
  }
}
