import type {
  AvailabilityStatus,
  TravelReadiness,
  RecentBrandEntry,
  RecentBrandInput,
  TrainingEntry,
  TrainingEntryInput,
} from "@shared";
import {
  AVAILABLE_FROM_MAX_DAYS_AHEAD,
  isAvailableFromInRange,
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
  // UX phase B3a: after coerceAvailabilityWrite (an old app's BUSY +
  // busyUntil arrives as NOT_AVAILABLE + availableFrom).
  availabilityStatus?: AvailabilityStatus | null;
  availableFrom?: string | null;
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
  // UX phase B3a.
  availableFrom?: Date | null;
}

interface DateIssue {
  code: "custom";
  path: (string | number)[];
  message: string;
}

/**
 * Every day or month rule the body breaks against the Cairo calendar at
 * `now`: a recent brand's month after the current month, and (UX phase B3a)
 * an availableFrom not after today or more than AVAILABLE_FROM_MAX_DAYS_AHEAD
 * days ahead (an old app's busyUntil is checked as the availableFrom it
 * became).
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
    typeof input.availableFrom === "string" &&
    !isAvailableFromInRange(input.availableFrom, today)
  ) {
    issues.push({
      code: "custom",
      path: ["availableFrom"],
      message: `availableFrom must be after today, up to ${AVAILABLE_FROM_MAX_DAYS_AHEAD} days ahead`,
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
 * always writes availableFrom with it (UX phase B3a: the day or null) and
 * clears the deprecated busyUntil; null stores OPEN.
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
    ...(input.availabilityStatus !== undefined && {
      availabilityStatus: input.availabilityStatus ?? "OPEN",
      busyUntil: null,
      availableFrom:
        input.availabilityStatus !== null &&
        typeof input.availableFrom === "string"
          ? new Date(`${input.availableFrom}T00:00:00.000Z`)
          : null,
    }),
  };
}

/**
 * UX phase B3a: the travelGovernorates a travelReadiness write stores, or
 * nothing when the body has no travelReadiness. SELECTED_GOVERNORATES stores
 * the list sent, or keeps the stored one when none was sent (an old build
 * re-sending the value it read); with neither, 400 VALIDATION_FAILED. Any
 * other value (or null) clears the list.
 */
export function travelGovernoratesColumn(
  readiness: TravelReadiness | null | undefined,
  sent: readonly string[] | null | undefined,
  stored: readonly string[],
): { travelGovernorates?: string[] } {
  if (readiness === undefined) return {};
  if (readiness !== "SELECTED_GOVERNORATES") return { travelGovernorates: [] };
  const list = sent ?? stored;
  if (list.length === 0) {
    const message =
      "travelGovernorates needs at least one governorate when travelReadiness is SELECTED_GOVERNORATES";
    throw new ValidationError("Request validation failed", message, {
      field: "travelGovernorates",
      issues: [{ code: "custom", path: ["travelGovernorates"], message }],
    });
  }
  return { travelGovernorates: [...list] };
}
