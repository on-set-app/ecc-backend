import {
  METRICS_RANGE_SHAPE,
  PLATFORM_TIMEZONE,
  type MetricsBucket,
  type MetricsRange,
} from "@shared";

// =============================================================================
// Cairo calendar bucket math for the metrics endpoints. Everything here works
// on Cairo calendar days as `YYYY-MM-DD` strings; only `cairoDay` touches a
// real instant. SQL converts those days back to UTC instants (metrics-sql.ts),
// so DST is Postgres's problem, not ours.
// =============================================================================

const MS_PER_DAY = 86_400_000;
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
  /** Start of the equal-length period just before the range. */
  readonly previousStart: string;
  /** Exclusive end: the start of the bucket after today's. */
  readonly end: string;
}

/**
 * The buckets a range covers, ending with the (partial) bucket holding
 * today. The comparison period is the same number of whole buckets before
 * it, so "previous" for 7d is the seven Cairo days before the first one.
 */
export function rangeWindow(range: MetricsRange, now: Date): RangeWindow {
  const { bucket, count } = METRICS_RANGE_SHAPE[range];
  const current = bucketStartOf(cairoDay(now), bucket);
  const first = addBuckets(current, bucket, -(count - 1));
  const bucketStarts = Array.from({ length: count }, (_, i) =>
    addBuckets(first, bucket, i),
  );
  return {
    range,
    bucket,
    bucketStarts,
    previousStart: addBuckets(first, bucket, -count),
    end: addBuckets(current, bucket, 1),
  };
}

/** One value per bucket, zero where the query returned nothing. */
export function denseSeries(
  bucketStarts: readonly string[],
  totals: ReadonlyMap<string, number>,
): number[] {
  return bucketStarts.map((start) => totals.get(start) ?? 0);
}
