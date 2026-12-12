import { PLATFORM_TIMEZONE } from "../constants/schedule";
import { ShootModes, type ShootMode } from "../enums";

// =============================================================================
// Platform-day helpers. BACKEND ONLY.
// -----------------------------------------------------------------------------
// "A day" on this platform is a calendar day in PLATFORM_TIMEZONE (Cairo), and
// the day-granular rules read it from here: when a shoot is over
// (shoot-end.ts), when an apply deadline has passed (apply-deadline.ts), the
// hub's next shoot day and month, booking completion and the schedule
// reminders.
//
// Until round 4 set 2 this was scheduling/conflict.ts, beside the schedule
// clash checks built on the Calendar (blocked days). Both were removed; the
// day maths they shared with the features above is what is left.
// =============================================================================

const DAY_PARTS_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: PLATFORM_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * The `YYYY-MM-DD` calendar day an instant falls on, in platform time.
 *
 * Assembled from `formatToParts` rather than trusting a locale to emit an
 * ISO-shaped string: `en-CA` happens to produce `2026-09-12` on current ICU
 * builds, but that is a locale convention, not a guarantee, and a Node
 * upgrade quietly returning `12/09/2026` would corrupt every comparison in
 * this file while every type still checked.
 */
export function toPlatformDay(instant: Date): string {
  const parts = DAY_PARTS_FORMATTER.formatToParts(instant);
  const get = (type: string): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * The UTC instant at which a platform-time calendar day begins.
 *
 * The inverse of `toPlatformDay`, and the bridge back into SQL: a query
 * bounded by "since the start of this month" needs an instant, and using
 * UTC midnight would count work from the last two or three hours of the
 * previous month into this one.
 *
 * Method: assume UTC midnight, measure how far that instant's platform-time
 * rendering sits from UTC, then subtract — and re-measure the offset at the
 * candidate. The second pass matters on Egypt's spring-forward day (last
 * Friday of April, 00:00 → 01:00): its midnight does not exist, the first
 * pass lands an hour early on the previous day, and the re-measured offset
 * moves it to the day's real first instant (01:00 local). On every other day
 * both passes agree.
 */
export function platformDayStartUtc(day: string): Date {
  const assumed = new Date(`${day}T00:00:00.000Z`);
  const first = new Date(assumed.getTime() - platformOffsetMs(assumed));
  return new Date(assumed.getTime() - platformOffsetMs(first));
}

/** How far ahead of UTC platform time is at `instant`, in milliseconds. */
function platformOffsetMs(instant: Date): number {
  const parts = OFFSET_PARTS_FORMATTER.formatToParts(instant);
  const get = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asUtc - instant.getTime();
}

const OFFSET_PARTS_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: PLATFORM_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** The first day of the platform-time month containing `instant`. */
export function platformMonthStart(instant: Date): string {
  return `${toPlatformDay(instant).slice(0, 7)}-01`;
}

/**
 * An inclusive span of calendar days. A single day has start === end.
 *
 * `days`, when present, narrows the span to exactly those days (sorted,
 * unique, all within start..end) — a shootMode DAYS project. A window without
 * it is every day from start to end.
 */
export interface DayWindow {
  readonly start: string;
  readonly end: string;
  readonly days?: readonly string[];
}

/**
 * The day window of a project, or null when it has no start date.
 *
 * A missing `shootEnd` means a ONE-DAY shoot, not an open-ended one.
 *
 * An end before the start is clamped rather than rejected: the DTO layer
 * already refuses that combination on write, so a row carrying it is old or
 * hand-edited data, and silently treating it as a one-day shoot is better
 * than throwing inside a read path that renders a feed.
 */
export function projectDayWindow(
  shootStart: Date | null,
  shootEnd: Date | null,
  shootMode: ShootMode = ShootModes.Range,
  shootDays: readonly string[] = [],
): DayWindow | null {
  // Production round 1: a DAYS project is the set of its days. The list is
  // authoritative — shootStart/shootEnd are derived from it on write — so an
  // empty list (never written by the API) falls back to the stored window
  // rather than reporting "no dates".
  if (shootMode === ShootModes.Days && shootDays.length > 0) {
    const days = [...new Set(shootDays)].sort();
    return { start: days[0], end: days[days.length - 1], days };
  }
  if (!shootStart) return null;
  const start = toPlatformDay(shootStart);
  const end = shootEnd ? toPlatformDay(shootEnd) : start;
  return { start, end: end < start ? start : end };
}

/**
 * The calendar day `days` after (or, negative, before) `day`.
 *
 * Goes through `Date.UTC` purely as a calendar calculator — the value never
 * leaves as an instant, so the choice of UTC here has no timezone meaning and
 * cannot shift a result. It is arithmetic on a date, not a conversion.
 */
export function shiftPlatformDay(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + days));
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(
    next.getUTCDate(),
  )}`;
}
