import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";

import {
  Events,
  platformDayStartUtc,
  RATING_REMINDER_DELAY_HOURS,
  RATING_REMINDER_WINDOW_DAYS,
  SHOOT_REMINDER_LEAD_DAYS,
  toPlatformDay,
  type RatingReminderPayload,
  type ShootEventPayload,
} from "@shared";

import { publishedCity } from "../project/published-location";

import { ScheduleRepository } from "./schedule.repository";
import { emitSettled } from "../../common/events/emit-settled";

// =============================================================================
// ScheduleService — the three scheduled notification sweeps (ON-SET Phase 8).
// -----------------------------------------------------------------------------
// These are the only notifications in the system nobody triggered. That is
// what makes them worth being careful about: a user-triggered notification
// arriving twice is a bug, a cron-triggered one arriving twice teaches the
// user that this app buzzes for nothing.
//
// Every sweep has the same shape:
//   1. find rows due, bounded by a window AND a batch limit
//   2. STAMP them (before emitting — see the repository's note)
//   3. emit one event per row
//   4. return the count so the cron can report a filled batch
//
// Windows are computed in platform time, not UTC. "Shooting today" means the
// talent's today; a UTC day boundary would send the shoot-day notification
// three hours into the previous evening.
// =============================================================================

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
/** A reminder stamp older than this belongs to an earlier listed day. */
const REMINDER_REARM_MS = 12 * MS_PER_HOUR;

@Injectable()
export class ScheduleService {
  constructor(
    private readonly repo: ScheduleRepository,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * T-2 shoot reminder.
   *
   * The window is rolling, not calendar: `(now + lead - 1h, now + lead]`,
   * matched to the hourly cadence. A calendar-day window would fire the
   * reminder for a whole day's shoots at whatever hour the sweep happened to
   * run, which for an 06:00 call time could be the evening before.
   */
  async sweepShootReminders(now: Date, limit: number): Promise<number> {
    const to = new Date(now.getTime() + SHOOT_REMINDER_LEAD_DAYS * MS_PER_DAY);
    const from = new Date(to.getTime() - MS_PER_HOUR);
    // Production round 1: a DAYS project's listed day is stored as that
    // day's T00:00Z — the same instant a RANGE shootStart carries — so the
    // day whose start lands in this window is the one being reminded about.
    // Listed days are >= 24h apart, so a stamp older than half a day belongs
    // to an earlier day and re-arms the booking.
    const restampBefore = new Date(now.getTime() - REMINDER_REARM_MS);
    const due = await this.repo.findShootsDueForReminder(from, to, limit, {
      day: dayStartingIn(from, to),
      restampBefore,
    });
    if (due.length === 0) return 0;

    await this.repo.markShootRemindersSent(
      due.map((d) => d.id),
      now,
      restampBefore,
    );
    for (const row of due) {
      const payload: ShootEventPayload = {
        bookingId: row.id,
        roleId: row.roleId,
        recipientUserId: row.talent.userId,
        roleTitle: row.role.title,
        projectTitle: row.role.project.title,
        producerCompanyName: row.role.project.producer.companyName,
        city: publishedCity(row.role.project.city),
        // Deliberately withheld two days out. The reveal rule is about
        // need, and the need is on the day.
        addressLine: null,
        leadDays: SHOOT_REMINDER_LEAD_DAYS,
      };
      await emitSettled(this.events, Events.ShootReminder, payload);
    }
    return due.length;
  }

  /**
   * Shoot-day morning notification, carrying the address.
   *
   * Every row is an ACCEPTED booking held by the recipient, which is exactly
   * the audience the address reveal permits — see BookingMapper's
   * canRevealAddress. This is the one notification that carries one.
   */
  async sweepShootDay(now: Date, limit: number): Promise<number> {
    const today = toPlatformDay(now);
    const from = platformDayStartUtc(today);
    const to = new Date(platformDayStartUtc(nextDay(today)).getTime() - 1);
    // Production round 1: a DAYS project is due on every listed day, so a
    // stamp from before today re-arms it; today's stamp still deduplicates.
    const due = await this.repo.findShootsToday(from, to, limit, {
      day: today,
      restampBefore: from,
    });
    if (due.length === 0) return 0;

    await this.repo.markShootDayNotified(
      due.map((d) => d.id),
      now,
      from,
    );
    for (const row of due) {
      const payload: ShootEventPayload = {
        bookingId: row.id,
        roleId: row.roleId,
        recipientUserId: row.talent.userId,
        roleTitle: row.role.title,
        projectTitle: row.role.project.title,
        producerCompanyName: row.role.project.producer.companyName,
        city: publishedCity(row.role.project.city),
        addressLine: row.role.project.addressLine,
        leadDays: 0,
      };
      await emitSettled(this.events, Events.ShootToday, payload);
    }
    return due.length;
  }

  /**
   * Rating nudge, once per completed booking the talent has not reviewed.
   *
   * Bounded on BOTH ends. The lower bound (a day after completion) lets the
   * shoot settle; the upper bound (two weeks) is the point past which the
   * memory is gone and the nudge is just noise. A booking that ages out of
   * the window is never nudged rather than nudged late.
   */
  async sweepRatingReminders(now: Date, limit: number): Promise<number> {
    const completedTo = new Date(
      now.getTime() - RATING_REMINDER_DELAY_HOURS * MS_PER_HOUR,
    );
    const completedFrom = new Date(
      now.getTime() - RATING_REMINDER_WINDOW_DAYS * MS_PER_DAY,
    );
    const due = await this.repo.findBookingsDueForRatingNudge(
      completedFrom,
      completedTo,
      limit,
    );
    if (due.length === 0) return 0;

    await this.repo.markRatingRemindersSent(
      due.map((d) => d.id),
      now,
    );
    for (const row of due) {
      // Round 4 simplification 02: closed while the talent has the producer
      // blocked (a rating answers BOOKING_CLOSED), so no nudge. Stamped
      // above all the same, so the row does not come back every run.
      if (row.talent.blockedProducers.includes(row.producerId)) continue;
      const payload: RatingReminderPayload = {
        bookingId: row.id,
        recipientUserId: row.talent.userId,
        roleTitle: row.role.title,
        projectTitle: row.role.project.title,
        producerCompanyName: row.role.project.producer.companyName,
      };
      await emitSettled(this.events, Events.RatingReminder, payload);
    }
    return due.length;
  }
}

/** `YYYY-MM-DD` plus one day. Calendar arithmetic; the UTC is not a timezone. */
function nextDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/**
 * The `YYYY-MM-DD` whose stored instant (T00:00Z, the encoding every shoot
 * date uses) falls in `(from, to]`, or null. The window is one hour, so at
 * most one day qualifies.
 */
function dayStartingIn(from: Date, to: Date): string | null {
  const day = to.toISOString().slice(0, 10);
  const start = new Date(`${day}T00:00:00.000Z`).getTime();
  return start > from.getTime() && start <= to.getTime() ? day : null;
}
