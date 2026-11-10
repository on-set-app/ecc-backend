import {
  METRICS_RANGE_SHAPE,
  PLATFORM_TIMEZONE,
  type MetricsBucket,
  type MetricsRange,
} from "@shared";

// =============================================================================
// Cairo calendar bucket math for the metrics endpoints. Buckets are Cairo
// calendar days as `YYYY-MM-DD` strings; range bounds are UTC instants
// (cairoDayStart), which SQL compares against the stored UTC columns.
// =============================================================================

const MS_PER_DAY = 86_400_000;
const MS_PER_HALF_DAY = MS_PER_DAY / 2;
const DAYS_PER_WEEK = 7;
/** JS getUTCDay() of Saturday, the first day of the Egyptian week. */
const SATURDAY = 6;

const CAIRO_DAY_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: PLATFORM_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The Cairo calendar day an instant falls on. */
export function cairoDay(instant: Date): string {
  // en-CA formats as YYYY-MM-DD.
  return CAIRO_DAY_FORMAT.format(instant);
}

const CAIRO_WALL_CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: PLATFORM_TIMEZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** Cairo's UTC offset at an instant, in ms (e.g. +2 h in winter). */
function cairoOffsetMs(instant: Date): number {
  const parts = Object.fromEntries(
    CAIRO_WALL_CLOCK.formatToParts(instant).map((p) => [p.type, p.value]),
  );
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return wall - Math.floor(instant.getTime() / 1000) * 1000;
}

/**
 * The first instant of a Cairo calendar day. Tries the offsets in force
 * half a day either side and keeps the earliest that lands on the day, so a
 * day whose midnight is skipped by DST starts at 01:00 instead.
 */
export function cairoDayStart(day: string): Date {
  const naive = parseDay(day).getTime();
  const offsets = new Set([
    cairoOffsetMs(new Date(naive - MS_PER_HALF_DAY)),
    cairoOffsetMs(new Date(naive + MS_PER_HALF_DAY)),
  ]);
  const starts = [...offsets]
    .map((offset) => naive - offset)
    .filter((t) => cairoDay(new Date(t)) === day);
  return new Date(Math.min(...starts));
}

function parseDay(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

function formatDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The first day of the bucket `day` belongs to (weeks start Saturday). */
export function bucketStartOf(day: string, bucket: MetricsBucket): string {
  const date = parseDay(day);
  if (bucket === "day") return day;
  if (bucket === "month") return `${day.slice(0, 7)}-01`;
  const sinceSaturday =
    (date.getUTCDay() - SATURDAY + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  return formatDay(new Date(date.getTime() - sinceSaturday * MS_PER_DAY));
}

/** Move a bucket start by `n` buckets (negative goes back). */
export function addBuckets(
  start: string,
  bucket: MetricsBucket,
  n: number,
): string {
  const date = parseDay(start);
  if (bucket === "month") {
    return formatDay(
      new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + n, 1)),
    );
  }
  const days = bucket === "week" ? n * DAYS_PER_WEEK : n;
  return formatDay(new Date(date.getTime() + days * MS_PER_DAY));
}

export interface RangeWindow {
  readonly range: MetricsRange;
  readonly bucket: MetricsBucket;
  /** Cairo day starting each bucket, oldest first; the last holds today. */
  readonly bucketStarts: readonly string[];
  /** Start of the first bucket (Cairo midnight), as an instant. */
  readonly start: Date;
  /** Exclusive end: the start of the bucket after today's. */
  readonly end: Date;
  /**
   * Start of the comparison period. Like for like by duration: it ends at
   * `start` and lasts as long as the range has so far (now − start), so a
   * partial current bucket is not set against whole ones.
   */
  readonly previousFrom: Date;
}

/** The buckets a range covers, ending with the (partial) bucket of today. */
export function rangeWindow(range: MetricsRange, now: Date): RangeWindow {
  const { bucket, count } = METRICS_RANGE_SHAPE[range];
  const current = bucketStartOf(cairoDay(now), bucket);
  const first = addBuckets(current, bucket, -(count - 1));
  const bucketStarts = Array.from({ length: count }, (_, i) =>
    addBuckets(first, bucket, i),
  );
  const start = cairoDayStart(first);
  const elapsed = Math.max(0, now.getTime() - start.getTime());
  return {
    range,
    bucket,
    bucketStarts,
    start,
    end: cairoDayStart(addBuckets(current, bucket, 1)),
    previousFrom: new Date(start.getTime() - elapsed),
  };
}

/** One value per bucket, zero where the query returned nothing. */
export function denseSeries(
  bucketStarts: readonly string[],
  totals: ReadonlyMap<string, number>,
): number[] {
  return bucketStarts.map((start) => totals.get(start) ?? 0);
}
