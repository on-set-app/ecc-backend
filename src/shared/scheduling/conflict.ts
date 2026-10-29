import { PLATFORM_TIMEZONE } from "../constants/schedule";
import type { ConflictInfo, ConflictItem } from "../dto/availability";
import {
  ConflictChecks,
  ConflictKinds,
  ShootModes,
  type ShootMode,
} from "../enums";

// =============================================================================
// Schedule conflict detection — ON-SET Phase 8. BACKEND ONLY.
// -----------------------------------------------------------------------------
// Deliberately NOT mirrored to the mobile tree. The client renders the answer
// it was given; it never recomputes one. Two implementations of "do these
// clash" would disagree the first time either changed, and the one the user
// sees would not be the one the auto-decline acted on.
//
// Three properties this module is built around:
//
//   1. **It is day-granular.** Two shoots on the same day clash whether or
//      not their hours overlap. We do not collect call times, and a talent
//      cannot be in two places; comparing instants would silently clear a
//      real double-booking because one call was listed at 09:00 and the
//      other at 18:00.
//
//   2. **It is advisory.** Nothing built on this blocks anything. A talent
//      who wants both jobs may have a reason we cannot see — a half-day, an
//      evening shoot, an arrangement with both producers. The platform's job
//      is to make sure they know.
//
//   3. **"No dates" is not "no conflict."** A project without a shootStart
//      yields UNKNOWN, never NONE. Most projects published before Phase 8
//      have no dates at all, and reporting those as clear would turn the
//      feature into a source of false confidence.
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
 * A commitment the talent already has. `kind` decides which fields are
 * populated — BOOKING carries the project context, BLOCKED_DAY carries none
 * because a day the talent blocked themselves has no project behind it.
 */
export interface Commitment extends DayWindow {
  readonly kind: ConflictItem["kind"];
  readonly bookingId: string | null;
  readonly projectId: string | null;
  readonly projectTitle: string | null;
}

/**
 * The day window of a project, or null when it has no start date.
 *
 * A missing `shootEnd` means a ONE-DAY shoot, not an open-ended one. Treating
 * it as unbounded would make a single dateless-end project collide with every
 * future commitment the talent ever has — the feature would appear broken
 * rather than cautious.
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
 * Do two inclusive day spans touch?
 *
 * String comparison is exact for `YYYY-MM-DD`: fixed width, zero-padded, and
 * most-significant-first, so lexicographic order is chronological order. No
 * date parsing, and therefore no timezone, enters this comparison.
 */
export function windowsOverlap(a: DayWindow, b: DayWindow): boolean {
  if (!(a.start <= b.end && b.start <= a.end)) return false;
  // Production round 1: separate shoot days. A gap day between two listed
  // days is free — reporting it as a clash would be exactly the over-report
  // that teaches users to dismiss the warning.
  if (a.days && b.days) return a.days.some((day) => b.days!.includes(day));
  if (a.days) return a.days.some((day) => b.start <= day && day <= b.end);
  if (b.days) return b.days.some((day) => a.start <= day && day <= a.end);
  return true;
}

/**
 * Collapse a set of blocked days into contiguous ranges.
 *
 * Three separately-blocked days that happen to be consecutive are one piece
 * of information to the user ("you are away 12–14 Sep"), and listing them as
 * three identical rows in a conflict dialog reads as a malfunction. Input
 * need not be sorted or deduplicated.
 */
export function collapseBlockedDays(days: readonly string[]): DayWindow[] {
  const unique = [...new Set(days)].sort();
  const ranges: DayWindow[] = [];
  for (const day of unique) {
    const last = ranges[ranges.length - 1];
    if (last && nextDay(last.end) === day) {
      ranges[ranges.length - 1] = { start: last.start, end: day };
      continue;
    }
    ranges.push({ start: day, end: day });
  }
  return ranges;
}

/**
 * The calendar day after `day`.
 *
 * Goes through `Date.UTC` purely as a calendar calculator — the value never
 * leaves as an instant, so the choice of UTC here has no timezone meaning and
 * cannot shift a result. It is arithmetic on a date, not a conversion.
 */
function nextDay(day: string): string {
  return shiftPlatformDay(day, 1);
}

/**
 * The calendar day `days` after (or, negative, before) `day`. Calendar
 * arithmetic only, through `Date.UTC` — see `nextDay`.
 */
export function shiftPlatformDay(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + days));
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(
    next.getUTCDate(),
  )}`;
}

/** Turn collapsed blocked-day ranges into commitments. */
export function blockedDayCommitments(days: readonly string[]): Commitment[] {
  return collapseBlockedDays(days).map((range) => ({
    kind: ConflictKinds.BlockedDay,
    bookingId: null,
    projectId: null,
    projectTitle: null,
    start: range.start,
    end: range.end,
  }));
}

export interface DetectConflictsOptions {
  /**
   * Ignore commitments on this project.
   *
   * Used when checking a role against a project the talent is already booked
   * on: a producer casting one person in two roles of their own production
   * knows about both, and flagging it would train the user to dismiss the
   * warning that matters.
   */
  readonly excludeProjectId?: string;
}

/**
 * Check a candidate window against a talent's commitments.
 *
 * Pass `null` for `candidate` when the project has no shoot dates — the
 * caller should not fabricate a window to get an answer. That is the whole
 * reason UNKNOWN exists.
 */
export function detectConflicts(
  candidate: DayWindow | null,
  commitments: readonly Commitment[],
  options: DetectConflictsOptions = {},
): ConflictInfo {
  if (!candidate) return { status: ConflictChecks.Unknown, items: [] };

  const items = commitments
    .filter(
      (c) =>
        !(
          options.excludeProjectId !== undefined &&
          c.projectId === options.excludeProjectId
        ) && windowsOverlap(candidate, c),
    )
    .map(
      (c): ConflictItem => ({
        kind: c.kind,
        bookingId: c.bookingId,
        projectId: c.projectId,
        projectTitle: c.projectTitle,
        start: c.start,
        end: c.end,
      }),
    );

  return {
    status: items.length > 0 ? ConflictChecks.Conflict : ConflictChecks.None,
    items,
  };
}
