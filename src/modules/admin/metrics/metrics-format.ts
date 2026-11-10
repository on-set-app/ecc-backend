// Small formatting and arithmetic helpers shared by the metrics services.

const ACRONYMS: ReadonlySet<string> = new Set(["ID", "URL"]);
const DAYS_PER_WEEK = 7;
const HOURS_PER_DAY = 24;
/** Postgres extract(dow): 0 = Sunday … 6 = Saturday. */
const PG_SATURDAY = 6;

/** Talent display name, else producer company, else legal name. */
export function applicantName(user: {
  fullName: string | null;
  talentProfile: { displayName: string } | null;
  producerProfile: { companyName: string } | null;
}): string | null {
  return (
    user.talentProfile?.displayName ??
    user.producerProfile?.companyName ??
    user.fullName ??
    null
  );
}

/** A report as "Harassment · Talent profile". */
export function reportLabel(report: {
  reason: string;
  subjectType: string;
}): string {
  return `${humanizeEnum(report.reason)} · ${humanizeEnum(report.subjectType)}`;
}

/** "OFF_PLATFORM_CONTACT" → "Off platform contact"; keeps ID/URL. */
export function humanizeEnum(value: string): string {
  return value
    .split("_")
    .map((word, i) => {
      if (ACRONYMS.has(word)) return word;
      const lower = word.toLowerCase();
      return i === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    })
    .join(" ");
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Percentage 0–100 with one decimal; null when the denominator is 0. */
export function pct(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return roundTo((numerator / denominator) * 100, 1);
}

/** Plain ratio with two decimals; null when the denominator is 0. */
export function ratio(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return roundTo(numerator / denominator, 2);
}

/** Hours with two decimals, passing null through. */
export function roundHours(hours: number | null): number | null {
  return hours === null ? null : roundTo(hours, 2);
}

export interface HeatmapCell {
  /** Postgres day of week, 0 = Sunday. */
  readonly dow: number;
  readonly hour: number;
  readonly count: number;
}

/** 7 × 24 grid, row 0 = Saturday (the Egyptian week start). */
export function buildHeatmap(cells: readonly HeatmapCell[]): number[][] {
  const grid = Array.from({ length: DAYS_PER_WEEK }, () =>
    Array.from({ length: HOURS_PER_DAY }, () => 0),
  );
  for (const { dow, hour, count } of cells) {
    const inRange =
      dow >= 0 && dow < DAYS_PER_WEEK && hour >= 0 && hour < HOURS_PER_DAY;
    if (!inRange) continue;
    const row = (dow - PG_SATURDAY + DAYS_PER_WEEK) % DAYS_PER_WEEK;
    grid[row][hour] += count;
  }
  return grid;
}
