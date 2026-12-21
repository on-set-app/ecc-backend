import type {
  AvailabilityStatus,
  ClothingSize,
  RecentBrandEntry,
  RecentBrandInput,
  TrainingEntry,
  TrainingEntryInput,
} from "@shared";
import {
  BUSY_UNTIL_MAX_DAYS_AHEAD,
  isBusyUntilInRange,
  isFutureMonth,
  isRecentBrandMonth,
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
// write into the columns to store: null erases (a list stores [],
// availabilityStatus stores OPEN), and recent brands older than the window
// are dropped. Explicit fields only: never a spread of the input.
// =============================================================================

/** The B1 keys of a validated create or update body. */
export interface TalentProfileDataInput {
  playingAgeMin?: number | null;
  playingAgeMax?: number | null;
  training?: TrainingEntryInput[] | null;
  recentBrands?: RecentBrandInput[] | null;
  notOpenTo?: string[] | null;
  chestCm?: number | null;
  waistCm?: number | null;
  hipsCm?: number | null;
  // UX phase B3b.
  inseamCm?: number | null;
  shouldersCm?: number | null;
  topSize?: ClothingSize | null;
  availabilityStatus?: AvailabilityStatus | null;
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
  // UX phase B3b.
  inseamCm?: number | null;
  shouldersCm?: number | null;
  topSize?: ClothingSize | null;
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
 * `now`: a recent brand's month after the current month, and a BUSY
 * busyUntil before today or more than BUSY_UNTIL_MAX_DAYS_AHEAD days ahead.
 * A month older than the window is not an issue: profileDataColumns drops it.
 */
export function findProfileDateIssues(
  input: TalentProfileDataInput,
  now: Date,
): DateIssue[] {
  const today = toPlatformDay(now);
  const currentMonth = today.slice(0, 7);
  const issues: DateIssue[] = [];
  input.recentBrands?.forEach((entry, index) => {
    if (isFutureMonth(entry.month, currentMonth)) {
      issues.push({
        code: "custom",
        path: ["recentBrands", index, "month"],
        message: "month cannot be after the current month",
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
 * The columns a validated body writes. Lists replace the stored list, and
 * null stores []; training titles and places and brand names are public
 * text, so they get the bio's contact redaction. Recent brands older than
 * the window at `now` (Cairo month) are dropped, so the stored list never
 * holds more than was sent (at most RECENT_BRANDS_MAX). availabilityStatus
 * always writes busyUntil with it: the day for BUSY, null otherwise; null
 * stores OPEN.
 */
export function profileDataColumns(
  input: TalentProfileDataInput,
  now: Date = new Date(),
): TalentProfileDataColumns {
  const currentMonth = toPlatformDay(now).slice(0, 7);
  return {
    ...(input.playingAgeMin !== undefined && {
      playingAgeMin: input.playingAgeMin,
    }),
    ...(input.playingAgeMax !== undefined && {
      playingAgeMax: input.playingAgeMax,
    }),
    ...(input.training !== undefined && {
      training: (input.training ?? []).map((entry) => ({
        title: redactContactDetails(entry.title),
        place: redactContactDetails(entry.place ?? null),
        year: entry.year ?? null,
      })),
    }),
    ...(input.recentBrands !== undefined && {
      recentBrands: (input.recentBrands ?? [])
        .filter((entry) => isRecentBrandMonth(entry.month, currentMonth))
        .map((entry) => ({
          category: entry.category,
          month: entry.month,
          brand: redactContactDetails(entry.brand ?? null),
          showBrand: entry.showBrand,
        })),
    }),
    ...(input.notOpenTo !== undefined && { notOpenTo: input.notOpenTo ?? [] }),
    ...(input.chestCm !== undefined && { chestCm: input.chestCm }),
    ...(input.waistCm !== undefined && { waistCm: input.waistCm }),
    ...(input.hipsCm !== undefined && { hipsCm: input.hipsCm }),
    // UX phase B3b: null erases, like chest / waist / hips.
    ...(input.inseamCm !== undefined && { inseamCm: input.inseamCm }),
    ...(input.shouldersCm !== undefined && { shouldersCm: input.shouldersCm }),
    ...(input.topSize !== undefined && { topSize: input.topSize }),
    ...(input.availabilityStatus !== undefined && {
      availabilityStatus: input.availabilityStatus ?? "OPEN",
      busyUntil:
        input.availabilityStatus === "BUSY" &&
        typeof input.busyUntil === "string"
          ? new Date(`${input.busyUntil}T00:00:00.000Z`)
          : null,
    }),
  };
}
