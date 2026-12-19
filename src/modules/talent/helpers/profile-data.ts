import type {
  AvailabilityStatus,
  RecentBrandEntry,
  RecentBrandInput,
  TrainingEntry,
  TrainingEntryInput,
} from "@shared";
import {
  BUSY_UNTIL_MAX_DAYS_AHEAD,
  isBusyUntilInRange,
  isRecentBrandMonth,
  RECENT_BRANDS_WINDOW_MONTHS,
  toPlatformDay,
} from "@shared";

import { redactContactDetails } from "../../../common/anti-leakage/anti-leakage";
import { ValidationError } from "../../../common/errors/app-error";

// =============================================================================
// Talent profile phase (B1) — the write side of the new talent data.
// -----------------------------------------------------------------------------
// The shared schemas check shape, bounds and the cross-field rules, and read
// "today" leniently (they carry no time-zone data). This file re-checks the
// day and month rules against the exact Cairo day, and turns a validated
// write into the columns to store. Explicit fields only: never a spread of
// the input.
// =============================================================================

/** The B1 keys of a validated create or update body. */
export interface TalentProfileDataInput {
  playingAgeMin?: number | null;
  playingAgeMax?: number | null;
  training?: TrainingEntryInput[];
  recentBrands?: RecentBrandInput[];
  notOpenTo?: string[];
  chestCm?: number | null;
  waistCm?: number | null;
  hipsCm?: number | null;
  availabilityStatus?: AvailabilityStatus;
  busyUntil?: string | null;
}

/** The B1 columns a write sets; a key is absent when the body left it out. */
export interface TalentProfileDataColumns {
  playingAgeMin?: number | null;
  playingAgeMax?: number | null;
  training?: TrainingEntry[];
  recentBrands?: RecentBrandEntry[];
  notOpenTo?: string[];
  chestCm?: number | null;
  waistCm?: number | null;
  hipsCm?: number | null;
  availabilityStatus?: AvailabilityStatus;
  busyUntil?: Date | null;
}

interface DateIssue {
  code: "custom";
  path: (string | number)[];
  message: string;
}

/**
 * Every day or month rule the body breaks against the Cairo calendar at
 * `now`: a recent brand's month after the current month or more than
 * RECENT_BRANDS_WINDOW_MONTHS before it, and a BUSY busyUntil before today
 * or more than BUSY_UNTIL_MAX_DAYS_AHEAD days ahead.
 */
export function findProfileDateIssues(
  input: TalentProfileDataInput,
  now: Date,
): DateIssue[] {
  const today = toPlatformDay(now);
  const currentMonth = today.slice(0, 7);
  const issues: DateIssue[] = [];
  input.recentBrands?.forEach((entry, index) => {
    if (!isRecentBrandMonth(entry.month, currentMonth)) {
      issues.push({
        code: "custom",
        path: ["recentBrands", index, "month"],
        message: `month must be within the last ${RECENT_BRANDS_WINDOW_MONTHS} months`,
      });
    }
  });
  if (
    input.availabilityStatus === "BUSY" &&
    typeof input.busyUntil === "string" &&
    !isBusyUntilInRange(input.busyUntil, today)
  ) {
    issues.push({
      code: "custom",
      path: ["busyUntil"],
      message: `busyUntil must be from today up to ${BUSY_UNTIL_MAX_DAYS_AHEAD} days ahead`,
    });
  }
  return issues;
}

/** 400 VALIDATION_FAILED naming the first bad field, like the Zod pipe. */
export function assertProfileDates(
  input: TalentProfileDataInput,
  now: Date = new Date(),
): void {
  const issues = findProfileDateIssues(input, now);
  const first = issues[0];
  if (first) {
    throw new ValidationError("Request validation failed", first.message, {
      field: first.path.join("."),
      issues,
    });
  }
}

/**
 * The columns a validated body writes. Lists replace the stored list;
 * training titles and places and brand names are public text, so they get
 * the bio's contact redaction. availabilityStatus always writes busyUntil
 * with it: the day for BUSY, null for OPEN and NOT_LOOKING.
 */
export function profileDataColumns(
  input: TalentProfileDataInput,
): TalentProfileDataColumns {
  return {
    ...(input.playingAgeMin !== undefined && {
      playingAgeMin: input.playingAgeMin,
    }),
    ...(input.playingAgeMax !== undefined && {
      playingAgeMax: input.playingAgeMax,
    }),
    ...(input.training !== undefined && {
      training: input.training.map((entry) => ({
        title: redactContactDetails(entry.title),
        place: redactContactDetails(entry.place ?? null),
        year: entry.year ?? null,
      })),
    }),
    ...(input.recentBrands !== undefined && {
      recentBrands: input.recentBrands.map((entry) => ({
        category: entry.category,
        month: entry.month,
        brand: redactContactDetails(entry.brand ?? null),
        showBrand: entry.showBrand,
      })),
    }),
    ...(input.notOpenTo !== undefined && { notOpenTo: input.notOpenTo }),
    ...(input.chestCm !== undefined && { chestCm: input.chestCm }),
    ...(input.waistCm !== undefined && { waistCm: input.waistCm }),
    ...(input.hipsCm !== undefined && { hipsCm: input.hipsCm }),
    ...(input.availabilityStatus !== undefined && {
      availabilityStatus: input.availabilityStatus,
      busyUntil:
        input.availabilityStatus === "BUSY" &&
        typeof input.busyUntil === "string"
          ? new Date(`${input.busyUntil}T00:00:00.000Z`)
          : null,
    }),
  };
}
