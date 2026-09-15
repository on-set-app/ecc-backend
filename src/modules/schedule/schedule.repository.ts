import { Injectable } from "@nestjs/common";

import { PrismaService } from "../../infra/prisma/prisma.service";

// =============================================================================
// Scheduled-notification persistence — ON-SET Phase 8.
// -----------------------------------------------------------------------------
// Three sweeps, three dedup stamps, one shape.
//
// Each finder selects everything the notification renders, so the listener
// never re-queries rows the sweep already had. Each stamper is called BEFORE
// the events are emitted: a duplicate lock-screen push is a worse failure
// than a missed one, and stamping first means a crash mid-fan-out loses the
// remainder of one batch rather than re-notifying everyone next tick.
// =============================================================================

/** Everything a shoot reminder or shoot-day notification renders. */
export type ShootDueRow = {
  id: string;
  roleId: string;
  role: {
    title: string;
    project: {
      title: string;
      city: string;
      addressLine: string | null;
      producer: { companyName: string };
    };
  };
  talent: { userId: string };
};

export type RatingDueRow = {
  id: string;
  role: {
    title: string;
    project: { title: string; producer: { companyName: string } };
  };
  talent: { userId: string };
};

const SHOOT_SELECT = {
  id: true,
  roleId: true,
  role: {
    select: {
      title: true,
      project: {
        select: {
          title: true,
          city: true,
          addressLine: true,
          producer: { select: { companyName: true } },
        },
      },
    },
  },
  talent: { select: { userId: true } },
} as const;

@Injectable()
export class ScheduleRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * ACCEPTED bookings whose shoot starts inside `(from, to]` and which have
   * not had a reminder yet.
   *
   * ACCEPTED only — an ISSUED offer is not a commitment, and reminding
   * someone about a shoot they never agreed to would be an advert.
   */
  findShootsDueForReminder(
    from: Date,
    to: Date,
    limit: number,
  ): Promise<ShootDueRow[]> {
    return this.prisma.booking.findMany({
      where: {
        status: "ACCEPTED",
        shootReminderSentAt: null,
        role: {
          project: {
            deletedAt: null,
            shootStart: { gt: from, lte: to },
          },
        },
      },
      select: SHOOT_SELECT,
      take: limit,
    });
  }

  /**
   * ACCEPTED bookings shooting inside `[from, to]` that have not had the
   * shoot-day notification.
   *
   * The window is the caller's platform-time day expressed as instants, not
   * a `DATE()` cast: casting the column would discard the index the P2
   * migration added on Project(shootStart).
   */
  findShootsToday(from: Date, to: Date, limit: number): Promise<ShootDueRow[]> {
    return this.prisma.booking.findMany({
      where: {
        status: "ACCEPTED",
        shootDayNotifiedAt: null,
        role: {
          project: {
            deletedAt: null,
            shootStart: { gte: from, lte: to },
          },
        },
      },
      select: SHOOT_SELECT,
      take: limit,
    });
  }

  /**
   * COMPLETED bookings the talent has not rated, inside the nudge window.
   *
   * The lower bound matters as much as the upper: past it a review is
   * archaeology and the nudge is noise, so a booking that ages out is never
   * nudged rather than being nudged late.
   */
  findBookingsDueForRatingNudge(
    completedFrom: Date,
    completedTo: Date,
    limit: number,
  ): Promise<RatingDueRow[]> {
    return this.prisma.booking.findMany({
      where: {
        status: "COMPLETED",
        ratingReminderSentAt: null,
        completedAt: { gte: completedFrom, lte: completedTo },
        // Nothing to nudge if they already reviewed. `none` on the scoped
        // direction rather than on ratings as a whole — the producer's
        // review of the talent is a different row and must not suppress it.
        ratings: { none: { direction: "TALENT_RATES_PRODUCER" } },
      },
      select: {
        id: true,
        role: {
          select: {
            title: true,
            project: {
              select: {
                title: true,
                producer: { select: { companyName: true } },
              },
            },
          },
        },
        talent: { select: { userId: true } },
      },
      take: limit,
    });
  }

  /** Stamp shoot reminders as sent. Called before the events are emitted. */
  async markShootRemindersSent(
    ids: readonly string[],
    now: Date,
  ): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.booking.updateMany({
      where: { id: { in: [...ids] }, shootReminderSentAt: null },
      data: { shootReminderSentAt: now },
    });
  }

  async markShootDayNotified(ids: readonly string[], now: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.booking.updateMany({
      where: { id: { in: [...ids] }, shootDayNotifiedAt: null },
      data: { shootDayNotifiedAt: now },
    });
  }

  async markRatingRemindersSent(
    ids: readonly string[],
    now: Date,
  ): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.booking.updateMany({
      where: { id: { in: [...ids] }, ratingReminderSentAt: null },
      data: { ratingReminderSentAt: now },
    });
  }
}
