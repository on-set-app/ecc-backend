import { z } from "zod";
import { EgyptGovernorates } from "../taxonomy/egypt";
import {
  AvailabilityStatusInputValues,
  ActingGenreValues,
  AvailabilityStatusValues,
  BloodTypeValues,
  BodyBuildValues,
  BrandCategoryValues,
  ClothingSizeValues,
  ContentTypeValues,
  CreditBillingValues,
  DialectValues,
  EducationLevelValues,
  EyeColorValues,
  EyewearValues,
  ExperienceLevelValues,
  FacialHairValues,
  GenderIdentityValues,
  GenderValues,
  genderOf,
  HairColorValues,
  HairLengthValues,
  HairTextureValues,
  IndustryValues,
  LocationPrecisionValues,
  MaritalStatusValues,
  ModelingPreferenceValues,
  normalizeTalentCategories,
  ProfileTabValues,
  ProfileVisibilityInputValues,
  RolePreferenceValues,
  SkinToneValues,
  SocialPlatformValues,
  TalentCategoryInputValues,
  TalentCategoryValues,
  TalentPromptValues,
  TalentSpecializationValues,
  StoredGenderValues,
  TalentCountFilterValues,
  TalentSearchLanguageValues,
  TalentSearchMissingValues,
  TalentSearchSortValues,
  TravelReadinessInputValues,
  VerificationStatusValues,
  WorkScheduleValues,
  type AvailabilityStatus,
  type AvailabilityStatusInput,
  type Gender,
  type GenderIdentity,
  type SocialPlatform,
  type TravelReadinessInput,
} from "../enums";
import { TRUST_LADDER_MAX } from "../constants/trust";
import { FEAR_CHIPS, LOOK_CHANGE_CHIPS } from "../taxonomy/attributes";
import { isCountryCode } from "../taxonomy/countries";
import { NOT_OPEN_TO_CHIPS } from "../taxonomy/profile";
import { toPlatformDay } from "../scheduling/platform-day";
import {
  BLOCK_NOTE_MAX,
  BLOCK_REASON_NEEDING_NOTE,
  BlockReasonValues,
} from "../taxonomy/block-reasons";
import { TalentCategoryField } from "./category";
import { MediaAssetView } from "./media";
import { SafeDisplayNameField, SafeNameField } from "./name";
import { SkillLevelCriteriaFields } from "./skill-level-criteria";

// =============================================================================
// Structured skills (ON-SET Phase 3) — picks of the skills taxonomy by stored
// value, with an optional proficiency level where the skill's section defines
// a scale. Stored in TalentProfile.skillsDetailed (jsonb); the service
// mirrors the bare skill values into the legacy `skills` String[] on every
// write so search/matching keep working unchanged. Free-form `skills` input
// remains accepted for old clients.
//
// Round 3: the taxonomy is database data (GET /v1/taxonomy/skills), so this
// schema checks shape only (size, duplicates). The API validates each pick
// against the live taxonomy — known skill, level on its scale, no NEW pick
// of an archived skill — and answers 400 VALIDATION_FAILED with the field
// path (skillsDetailed.<i>.skill | .level).
// =============================================================================

export const TALENT_SKILLS_DETAILED_MAX = 40;

/** A stored pick, as views return it: `level` is a string or absent. */
export const SkillPick = z.object({
  skill: z.string().trim().min(1),
  level: z.string().trim().min(1).optional(),
});
export type SkillPick = z.infer<typeof SkillPick>;

/**
 * A pick on input (round 4 set 3): `level` may also be `null`.
 *   string — set the level (it must be on the skill's section scale)
 *   null   — clear a stored level
 *   absent — no level, except on a BACKGROUND / LICENCE section, where the
 *            stored level is kept (SKILL_LEVEL_SCALES_KEPT_WHEN_OMITTED)
 * The server stores and returns SkillPick: never a null level.
 */
export const SkillPickInput = z.object({
  skill: z.string().trim().min(1),
  level: z.string().trim().min(1).nullable().optional(),
});
export type SkillPickInput = z.infer<typeof SkillPickInput>;

export const SkillsDetailedInput = z
  .array(SkillPickInput)
  .max(TALENT_SKILLS_DETAILED_MAX)
  .superRefine((picks, ctx) => {
    const seen = new Set<string>();
    picks.forEach((pick, index) => {
      if (seen.has(pick.skill)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "skill"],
          message: `duplicate skill ${pick.skill}`,
        });
      }
      seen.add(pick.skill);
    });
  });
export type SkillsDetailedInput = z.infer<typeof SkillsDetailedInput>;

// =============================================================================
// Social links — talent-managed row of external profiles, shown as an icon
// row on the public profile. Stored as an ordered jsonb array; PATCH
// semantics are full-array replace (same as skills/languages).
// =============================================================================

export const SOCIAL_LINKS_MAX = SocialPlatformValues.length;
export const SOCIAL_URL_MAX_LENGTH = 300;

// Host allowlist per platform (leading "www." is stripped before matching;
// subdomains of an allowed host also pass). WEBSITE accepts any https host.
export const SOCIAL_PLATFORM_HOSTS: Readonly<
  Record<SocialPlatform, readonly string[]>
> = {
  INSTAGRAM: ["instagram.com"],
  TIKTOK: ["tiktok.com"],
  YOUTUBE: ["youtube.com", "youtu.be"],
  FACEBOOK: ["facebook.com", "fb.com"],
  X: ["x.com", "twitter.com"],
  IMDB: ["imdb.com"],
  LINKEDIN: ["linkedin.com"],
  WEBSITE: [],
};

export const SocialLink = z.object({
  platform: z.enum(SocialPlatformValues),
  url: z
    .string()
    .trim()
    .url()
    .max(SOCIAL_URL_MAX_LENGTH)
    .startsWith("https://"),
});
export type SocialLink = z.infer<typeof SocialLink>;

function socialHostAllowed(platform: SocialPlatform, url: string): boolean {
  const allowed = SOCIAL_PLATFORM_HOSTS[platform];
  if (allowed.length === 0) return true; // WEBSITE: any https host
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  const host = hostname.startsWith("www.") ? hostname.slice(4) : hostname;
  return allowed.some((h) => host === h || host.endsWith(`.${h}`));
}

export const SocialLinksInput = z
  .array(SocialLink)
  .max(SOCIAL_LINKS_MAX)
  .superRefine((links, ctx) => {
    const seen = new Set<SocialPlatform>();
    links.forEach((link, index) => {
      if (seen.has(link.platform)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "platform"],
          message: `duplicate platform ${link.platform}`,
        });
      }
      seen.add(link.platform);
      if (!socialHostAllowed(link.platform, link.url)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "url"],
          message: `url host is not valid for ${link.platform}`,
        });
      }
    });
  });
export type SocialLinksInput = z.infer<typeof SocialLinksInput>;

// =============================================================================
// Comp-card attributes (ON-SET Phase 4) — the complete-profile hub's ~22
// structured fields. Optional and NULLABLE: absent means "leave as is",
// explicit null means "erase this value" (the hub must be able to take
// back a sensitive answer — review finding). Enum values
// are stable wire identifiers (display strings live in mobile i18n);
// fears / lookChanges store canonical Arabic chip values from
// shared/taxonomy/attributes.ts (same policy as skills).
// =============================================================================

const dedupe = <T>(values: readonly T[]): T[] => Array.from(new Set(values));

export const CompCardAttributeFields = {
  skinTone: z.enum(SkinToneValues).nullish(),
  clothingSize: z.enum(ClothingSizeValues).nullish(),
  shoeSizeEu: z.number().int().min(20).max(60).nullish(),
  hairColor: z.enum(HairColorValues).nullish(),
  hairTexture: z.enum(HairTextureValues).nullish(),
  hairLength: z.enum(HairLengthValues).nullish(),
  eyeColor: z.enum(EyeColorValues).nullish(),
  hasTattoo: z.boolean().nullish(),
  // Free text; only meaningful alongside hasTattoo = true (conditional
  // field in the hub — server stores whatever pair the client sends).
  tattooLocation: z.string().trim().min(1).max(80).nullish(),
  eyewear: z.enum(EyewearValues).nullish(),
  hasBraces: z.boolean().nullish(),
  isUnionMember: z.boolean().nullish(),
  hasPassport: z.boolean().nullish(),
  // UX phase B3a: the new list, and the old INTERNATIONAL (stored as sent;
  // every rule reads it as ALL_EGYPT).
  travelReadiness: z.enum(TravelReadinessInputValues).nullish(),
  // UX phase B3a: the governorates of SELECTED_GOVERNORATES, written with
  // travelReadiness (refineTalentProfileData). Absent keeps the stored list.
  travelGovernorates: z
    .array(z.enum(EgyptGovernorates))
    .max(EgyptGovernorates.length)
    .transform(dedupe)
    .nullish(),
  // UX phase B3a: body build.
  build: z.enum(BodyBuildValues).nullish(),
  fears: z
    .array(z.enum(FEAR_CHIPS))
    .max(FEAR_CHIPS.length)
    .transform(dedupe)
    .nullish(),
  lookChanges: z
    .array(z.enum(LOOK_CHANGE_CHIPS))
    .max(LOOK_CHANGE_CHIPS.length)
    .transform(dedupe)
    .nullish(),
  bloodType: z.enum(BloodTypeValues).nullish(),
  maritalStatus: z.enum(MaritalStatusValues).nullish(),
  educationLevel: z.enum(EducationLevelValues).nullish(),
  allergies: z.string().trim().min(1).max(200).nullish(),
  scars: z.string().trim().min(1).max(200).nullish(),
} as const;

// =============================================================================
// Talent profile phase (B1) — new talent data. Optional on every write:
// absent leaves the stored value and null erases it, like the comp-card
// fields (a list stores [], availabilityStatus stores OPEN). A list
// replaces the stored list ([] clears it, and for recentBrands / notOpenTo
// means "none"). Cross-field rules (playing age both-or-neither, busyUntil
// with availabilityStatus) are in refineTalentProfileData, applied to the
// create AND the update schema.
//
// Day and month rules: a platform day is a Cairo calendar day (UTC+2/+3).
// These schemas are shared with the apps and avoid time-zone data, so they
// read "today" as the UTC day of now or of now + 3 hours, and accept a value
// that passes for either: a phone in Cairo is never refused at a day
// boundary. The API re-checks the exact Cairo day (talent service).
// =============================================================================

export const PLAYING_AGE_MIN = 13;
export const PLAYING_AGE_MAX = 99;
export const TRAINING_MAX = 10;
export const TRAINING_TEXT_MAX = 80;
export const TRAINING_YEAR_MIN = 1950;
export const TRAINING_YEAR_MAX = 2100;
export const RECENT_BRANDS_MAX = 10;
export const RECENT_BRAND_NAME_MAX = 60;
/** A recent brand's month is at most this many months before the current one. */
export const RECENT_BRANDS_WINDOW_MONTHS = 12;
export const MEASUREMENT_CM_MIN = 40;
export const MEASUREMENT_CM_MAX = 200;
export const BUSY_UNTIL_MAX_DAYS_AHEAD = 365;
// UX phase B3a: availableFrom is after today and at most this many days
// ahead (an old app's busyUntil of today + 365 maps to today + 366).
export const AVAILABLE_FROM_MAX_DAYS_AHEAD = BUSY_UNTIL_MAX_DAYS_AHEAD + 1;
// UX phase B3a: the statuses that may carry an availableFrom day.
export const AVAILABILITY_STATUSES_WITH_DATE = [
  "LIMITED",
  "NOT_AVAILABLE",
] as const satisfies readonly AvailabilityStatus[];

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** Cairo is UTC+2, or UTC+3 in summer time: never behind UTC. */
const PLATFORM_MAX_UTC_OFFSET_MS = 3 * 60 * 60 * 1000;

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** The UTC calendar day of an instant, `YYYY-MM-DD`. */
function utcDay(instant: Date): string {
  return `${instant.getUTCFullYear()}-${pad2(instant.getUTCMonth() + 1)}-${pad2(
    instant.getUTCDate(),
  )}`;
}

/** A real calendar month in `YYYY-MM` form. */
export function isCalendarMonth(value: string): boolean {
  return MONTH_PATTERN.test(value);
}

/** A real calendar day in `YYYY-MM-DD` form (rejects 2026-02-30). */
export function isCalendarDay(value: string): boolean {
  if (!DAY_PATTERN.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

/** The calendar day `days` after `day` (calendar arithmetic, no time zone). */
export function addCalendarDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return utcDay(new Date(Date.UTC(y, m - 1, d + days)));
}

/** Months from `from` to `to` (both `YYYY-MM`); negative when `to` is earlier. */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

/**
 * True when `month` is not after `currentMonth` and at most
 * RECENT_BRANDS_WINDOW_MONTHS before it: the recent brands every view shows
 * (the owner's too). A write drops older entries instead of refusing them,
 * so a list read before a month boundary can be sent back after it.
 */
export function isRecentBrandMonth(
  month: string,
  currentMonth: string,
): boolean {
  if (!isCalendarMonth(month)) return false;
  const age = monthsBetween(month, currentMonth);
  return age >= 0 && age <= RECENT_BRANDS_WINDOW_MONTHS;
}

/** True when `month` is after `currentMonth` (both `YYYY-MM`). */
export function isFutureMonth(month: string, currentMonth: string): boolean {
  return isCalendarMonth(month) && monthsBetween(month, currentMonth) < 0;
}

/** True when `day` is from `today` up to BUSY_UNTIL_MAX_DAYS_AHEAD days later. */
export function isBusyUntilInRange(day: string, today: string): boolean {
  return (
    isCalendarDay(day) &&
    day >= today &&
    day <= addCalendarDays(today, BUSY_UNTIL_MAX_DAYS_AHEAD)
  );
}

/**
 * UX phase B3a: true when `day` is after `today` and at most
 * AVAILABLE_FROM_MAX_DAYS_AHEAD days later.
 */
export function isAvailableFromInRange(day: string, today: string): boolean {
  return (
    isCalendarDay(day) &&
    day > today &&
    day <= addCalendarDays(today, AVAILABLE_FROM_MAX_DAYS_AHEAD)
  );
}

/** UX phase B3a: may this status carry an availableFrom day? */
export function takesAvailableFrom(
  status: AvailabilityStatusInput | null | undefined,
): boolean {
  return (AVAILABILITY_STATUSES_WITH_DATE as readonly string[]).includes(
    status ?? "",
  );
}

/** The days "today" may be in Cairo at `now`, read without time-zone data. */
export function lenientPlatformDays(now: Date): string[] {
  const days = [
    utcDay(now),
    utcDay(new Date(now.getTime() + PLATFORM_MAX_UTC_OFFSET_MS)),
  ];
  return days[0] === days[1] ? [days[0]] : days;
}

export const TrainingEntryInput = z.object({
  title: z.string().trim().min(1).max(TRAINING_TEXT_MAX),
  place: z.string().trim().min(1).max(TRAINING_TEXT_MAX).nullish(),
  year: z
    .number()
    .int()
    .min(TRAINING_YEAR_MIN)
    .max(TRAINING_YEAR_MAX)
    .nullish(),
});
export type TrainingEntryInput = z.infer<typeof TrainingEntryInput>;

/** A training entry as stored and as every view returns it. */
export const TrainingEntry = z.object({
  title: z.string(),
  place: z.string().nullable(),
  year: z.number().int().nullable(),
});
export type TrainingEntry = z.infer<typeof TrainingEntry>;

export const RecentBrandInput = z.object({
  category: z.enum(BrandCategoryValues),
  month: z
    .string()
    .refine(isCalendarMonth, { message: "month must be YYYY-MM" })
    // Only a future month is refused. An entry older than the window is
    // dropped on write (talent service), never refused: a client may send
    // back a list it read before a month boundary.
    .refine(
      (month) =>
        lenientPlatformDays(new Date()).some(
          (day) => !isFutureMonth(month, day.slice(0, 7)),
        ),
      { message: "month cannot be after the current month" },
    ),
  brand: z.string().trim().min(1).max(RECENT_BRAND_NAME_MAX).nullish(),
  showBrand: z.boolean().default(false),
});
export type RecentBrandInput = z.infer<typeof RecentBrandInput>;

/** A recent brand as stored (the owner view returns it as is). */
export const RecentBrandEntry = z.object({
  category: z.enum(BrandCategoryValues),
  month: z.string().refine(isCalendarMonth),
  brand: z.string().nullable(),
  showBrand: z.boolean(),
});
export type RecentBrandEntry = z.infer<typeof RecentBrandEntry>;

/**
 * TalentPublicView.recentBrands: entries from the last
 * RECENT_BRANDS_WINDOW_MONTHS months for everyone. The owner gets showBrand;
 * everyone else gets the brand only where the talent chose to show it, and
 * no showBrand key.
 */
export const RecentBrandView = z.object({
  category: z.enum(BrandCategoryValues),
  month: z.string(),
  brand: z.string().nullable(),
  showBrand: z.boolean().optional(),
});
export type RecentBrandView = z.infer<typeof RecentBrandView>;

// =============================================================================
// Talent profile phase (B4) — readiness per profile tab (shared
// computeReadiness, matching/readiness.ts). Response-only, every key optional
// on the views so a client parsing an older server still works.
// =============================================================================

/** One checklist item; `key` is a READINESS_ITEMS key (unknown keys: tolerate). */
export const ProfileTabReadinessItem = z.object({
  key: z.string(),
  done: z.boolean(),
});
export type ProfileTabReadinessItem = z.infer<typeof ProfileTabReadinessItem>;

/** TalentPublicView.readiness (owner only): one entry per tab, in tab order. */
export const ProfileTabReadiness = z.object({
  tab: z.enum(ProfileTabValues),
  ready: z.boolean(),
  done: z.number().int().min(0),
  total: z.number().int().min(0),
  items: z.array(ProfileTabReadinessItem),
});
export type ProfileTabReadiness = z.infer<typeof ProfileTabReadiness>;

/**
 * TalentPublicView.sectionsSavedAt (owner only): when each "can be none"
 * section was last saved. A missing key was never saved.
 */
export const SectionsSavedAtView = z.object({
  lookChanges: z.string().datetime().optional(),
  recentBrands: z.string().datetime().optional(),
  notOpenTo: z.string().datetime().optional(),
});
export type SectionsSavedAtView = z.infer<typeof SectionsSavedAtView>;

/**
 * tabReady on producer-facing payloads (CASTING view, talent search rows,
 * saved-talent rows): a key per tab the talent's categories open, and only
 * those; `{}` for a talent with no tab.
 */
export const TabReadyView = z.object({
  ACTING: z.boolean().optional(),
  COMMERCIAL: z.boolean().optional(),
  MODELING: z.boolean().optional(),
});
export type TabReadyView = z.infer<typeof TabReadyView>;

const MeasurementCm = z
  .number()
  .int()
  .min(MEASUREMENT_CM_MIN)
  .max(MEASUREMENT_CM_MAX)
  .nullish();
const PlayingAge = z
  .number()
  .int()
  .min(PLAYING_AGE_MIN)
  .max(PLAYING_AGE_MAX)
  .nullish();

export const TalentProfileDataFields = {
  playingAgeMin: PlayingAge,
  playingAgeMax: PlayingAge,
  // null erases (stores []), like fears / lookChanges.
  training: z.array(TrainingEntryInput).max(TRAINING_MAX).nullish(),
  // At most RECENT_BRANDS_MAX sent; dropping aged-out entries only shrinks it.
  recentBrands: z.array(RecentBrandInput).max(RECENT_BRANDS_MAX).nullish(),
  notOpenTo: z
    .array(z.enum(NOT_OPEN_TO_CHIPS))
    .max(NOT_OPEN_TO_CHIPS.length)
    .transform(dedupe)
    .nullish(),
  chestCm: MeasurementCm,
  waistCm: MeasurementCm,
  hipsCm: MeasurementCm,
  // null erases: stores OPEN and clears busyUntil.
  // UX phase B3a: the new list, and the old BUSY (with busyUntil) and
  // NOT_LOOKING, stored as sent.
  availabilityStatus: z.enum(AvailabilityStatusInputValues).nullish(),
  busyUntil: z
    .string()
    .refine(isCalendarDay, { message: "busyUntil must be YYYY-MM-DD" })
    .nullish(),
  // UX phase B3a: the day a LIMITED / NOT_AVAILABLE talent is open again.
  availableFrom: z
    .string()
    .refine(isCalendarDay, { message: "availableFrom must be YYYY-MM-DD" })
    .nullish(),
} as const;

interface TalentProfileDataWrite {
  playingAgeMin?: number | null;
  playingAgeMax?: number | null;
  availabilityStatus?: AvailabilityStatusInput | null;
  busyUntil?: string | null;
  // UX phase B3a.
  availableFrom?: string | null;
  travelReadiness?: TravelReadinessInput | null;
  travelGovernorates?: string[] | null;
  gender?: Gender;
  genderIdentity?: GenderIdentity;
}

/**
 * The B1 cross-field rules, for both the create and the update schema:
 *   - playingAgeMin and playingAgeMax come together, both numbers (min ≤ max)
 *     or both null;
 *   - busyUntil comes only with availabilityStatus: required (today up to
 *     BUSY_UNTIL_MAX_DAYS_AHEAD days ahead) with BUSY, refused with OPEN,
 *     NOT_LOOKING or null (which clear it; null is accepted there).
 */
export function refineTalentProfileData(
  data: TalentProfileDataWrite,
  ctx: z.RefinementCtx,
  now: Date = new Date(),
): void {
  const issue = (path: string, message: string): void => {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  };
  const min = data.playingAgeMin;
  const max = data.playingAgeMax;
  if ((min === undefined) !== (max === undefined)) {
    issue(
      min === undefined ? "playingAgeMin" : "playingAgeMax",
      "playingAgeMin and playingAgeMax are written together",
    );
  } else if ((min === null) !== (max === null)) {
    issue(
      min === null ? "playingAgeMin" : "playingAgeMax",
      "playingAgeMin and playingAgeMax are both numbers or both null",
    );
  } else if (typeof min === "number" && typeof max === "number" && min > max) {
    issue("playingAgeMin", "playingAgeMin must be ≤ playingAgeMax");
  }

  const status = data.availabilityStatus;
  const busyUntil = data.busyUntil;
  if (status === undefined) {
    if (busyUntil !== undefined) {
      issue("busyUntil", "busyUntil is written with availabilityStatus");
    }
  } else if (status === "BUSY") {
    if (typeof busyUntil !== "string") {
      issue(
        "busyUntil",
        "busyUntil is required when availabilityStatus is BUSY",
      );
    } else if (
      !lenientPlatformDays(now).some((today) =>
        isBusyUntilInRange(busyUntil, today),
      )
    ) {
      issue(
        "busyUntil",
        `busyUntil must be from today up to ${BUSY_UNTIL_MAX_DAYS_AHEAD} days ahead`,
      );
    }
  } else if (typeof busyUntil === "string") {
    issue(
      "busyUntil",
      `busyUntil is not allowed when availabilityStatus is ${status ?? "null"}`,
    );
  }
  // UX phase B3a.
  refineAvailableFrom(status, data.availableFrom, issue, now);
  refineTravelGovernorates(
    data.travelReadiness,
    data.travelGovernorates,
    issue,
  );
  if (
    data.gender !== undefined &&
    data.genderIdentity !== undefined &&
    genderOf(data.genderIdentity) !== data.gender
  ) {
    issue(
      "genderIdentity",
      "genderIdentity must agree with gender (OTHER for NON_BINARY and PREFER_NOT_TO_SAY)",
    );
  }
}

/**
 * UX phase B3a: availableFrom comes only with availabilityStatus, only with
 * LIMITED or NOT_AVAILABLE (never with an old app's BUSY + busyUntil), and is
 * after today, at most AVAILABLE_FROM_MAX_DAYS_AHEAD days ahead. Null or
 * absent with a status means no date.
 */
function refineAvailableFrom(
  status: AvailabilityStatusInput | null | undefined,
  availableFrom: string | null | undefined,
  issue: (path: string, message: string) => void,
  now: Date,
): void {
  if (availableFrom === undefined) return;
  if (status === undefined) {
    issue("availableFrom", "availableFrom is written with availabilityStatus");
  } else if (availableFrom === null) {
    return;
  } else if (!takesAvailableFrom(status)) {
    issue(
      "availableFrom",
      `availableFrom is not allowed when availabilityStatus is ${status ?? "null"}`,
    );
  } else if (
    !lenientPlatformDays(now).some((today) =>
      isAvailableFromInRange(availableFrom, today),
    )
  ) {
    issue(
      "availableFrom",
      `availableFrom must be after today, up to ${AVAILABLE_FROM_MAX_DAYS_AHEAD} days ahead`,
    );
  }
}

/**
 * UX phase B3a: travelGovernorates comes only with travelReadiness; a
 * non-empty list only with SELECTED_GOVERNORATES (any other value clears the
 * stored list). SELECTED_GOVERNORATES without the list keeps the stored one;
 * the API refuses it when there is none.
 */
function refineTravelGovernorates(
  readiness: TravelReadinessInput | null | undefined,
  governorates: string[] | null | undefined,
  issue: (path: string, message: string) => void,
): void {
  if (governorates === undefined) return;
  const count = governorates?.length ?? 0;
  if (readiness === undefined) {
    issue(
      "travelGovernorates",
      "travelGovernorates is written with travelReadiness",
    );
  } else if (readiness === "SELECTED_GOVERNORATES") {
    if (count === 0) {
      issue(
        "travelGovernorates",
        "travelGovernorates needs at least one governorate when travelReadiness is SELECTED_GOVERNORATES",
      );
    }
  } else if (count > 0) {
    issue(
      "travelGovernorates",
      `travelGovernorates is not allowed when travelReadiness is ${readiness ?? "null"}`,
    );
  }
}

// =============================================================================
// UX phase B3b — more measurements. Optional on every write: absent leaves the
// stored value, null erases it (as chest / waist / hips). topSize takes the
// clothing size list. On read, inseam and shoulders follow chest / waist /
// hips (the owner, admins and verified producers; everyone else gets null),
// and topSize follows clothingSize (every audience).
// =============================================================================

export const INSEAM_CM_MIN = 30;
export const INSEAM_CM_MAX = 130;
export const SHOULDERS_CM_MIN = 20;
export const SHOULDERS_CM_MAX = 80;

const TalentMeasurementFields = {
  inseamCm: z.number().int().min(INSEAM_CM_MIN).max(INSEAM_CM_MAX).nullish(),
  shouldersCm: z
    .number()
    .int()
    .min(SHOULDERS_CM_MIN)
    .max(SHOULDERS_CM_MAX)
    .nullish(),
  topSize: z.enum(ClothingSizeValues).nullish(),
} as const;

// =============================================================================
// Design profile fields (docs/ux-phase/B9-design-profile-fields.md) — the
// talent profile fields the new design shows that the API lacked. Optional
// on every write: absent leaves the stored value, null erases it (a list
// stores []). A list replaces the stored list and is deduplicated. On read,
// nationality goes to the owner and casting viewers (producers past the
// gates, admins) and is null for everyone else; every other field goes to
// every audience, like eyeColor.
// =============================================================================

/** A list of one value set: at most every value once. */
const valueList = <T extends readonly [string, ...string[]]>(values: T) =>
  z.array(z.enum(values)).max(values.length).transform(dedupe).nullish();

export const TalentDesignFields = {
  // ISO 3166-1 alpha-2 (shared COUNTRY_CODES), any case in, upper case out.
  nationality: z
    .string()
    .trim()
    .toUpperCase()
    .refine(isCountryCode, { message: "must be an ISO 3166-1 alpha-2 code" })
    .nullish(),
  facialHair: z.enum(FacialHairValues).nullish(),
  remoteWork: z.boolean().nullish(),
  workSchedule: z.enum(WorkScheduleValues).nullish(),
  actingExperience: z.enum(ExperienceLevelValues).nullish(),
  commercialExperience: z.enum(ExperienceLevelValues).nullish(),
  modelingExperience: z.enum(ExperienceLevelValues).nullish(),
  specializations: valueList(TalentSpecializationValues),
  actingGenres: valueList(ActingGenreValues),
  rolePreferences: valueList(RolePreferenceValues),
  modelingPreferences: valueList(ModelingPreferenceValues),
  onCameraSpeaking: z.boolean().nullish(),
  preferredIndustries: valueList(IndustryValues),
  contentTypes: valueList(ContentTypeValues),
} as const;

// =============================================================================
// External work (ON-SET Phase 4) — self-added credits, disclaimered on the
// profile as "links you add yourself" vs the platform-verified Work
// history. Wire-up of the Phase 2 ExternalCredit model.
// =============================================================================

export const EXTERNAL_CREDITS_MAX = 10;

export const ExternalCreditInput = z.object({
  title: z.string().trim().min(2).max(120),
  url: z.string().trim().url().max(300).startsWith("https://").optional(),
  year: z.number().int().min(1950).max(2100).optional(),
  client: z.string().trim().min(1).max(80).optional(),
  note: z.string().trim().min(1).max(200).optional(),
  // Design profile fields: the credit's format, a key of the live project
  // type list (GET /v1/taxonomy/project-types; 400 PROJECT_TYPE_INVALID for
  // an unknown or archived one), and the billing.
  projectTypeKey: z.string().trim().min(1).max(80).optional(),
  billing: z.enum(CreditBillingValues).optional(),
});
export type ExternalCreditInput = z.infer<typeof ExternalCreditInput>;

export const ExternalCreditView = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string().nullable(),
  year: z.number().int().nullable(),
  client: z.string().nullable(),
  note: z.string().nullable(),
  // Design profile fields (optional on the wire: builds in use don't read them).
  projectTypeKey: z.string().nullable().optional(),
  billing: z.enum(CreditBillingValues).nullable().optional(),
});
export type ExternalCreditView = z.infer<typeof ExternalCreditView>;

// Q1.9 (QA F-04): the marketplace is adult-only until kid accounts ship —
// a 12-year-old profile was accepted and then silently invisible. Enforced
// at the boundary, like KID_TALENT is refused in SetRoleInput.
export const TALENT_MIN_AGE_YEARS = 18;
export const TALENT_MAX_AGE_YEARS = 100;
export function isAdultDob(iso: string, now: Date = new Date()): boolean {
  const dob = new Date(iso);
  if (Number.isNaN(dob.getTime())) return false;
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - TALENT_MIN_AGE_YEARS);
  const oldest = new Date(now);
  oldest.setUTCFullYear(oldest.getUTCFullYear() - TALENT_MAX_AGE_YEARS);
  return dob <= cutoff && dob >= oldest;
}

// QA 2026-11-02: skills and languages were unbounded — element length and
// list size both. Skills match the role-side bound (60); languages are
// short labels.
export const TALENT_SKILL_MAX_LENGTH = 60;
export const TALENT_SKILLS_MAX = 30;
export const TALENT_LANGUAGE_MAX_LENGTH = 40;
export const TALENT_LANGUAGES_MAX = 20;
const SkillList = z
  .array(z.string().trim().min(1).max(TALENT_SKILL_MAX_LENGTH))
  .max(TALENT_SKILLS_MAX);
const LanguageList = z
  .array(z.string().trim().min(1).max(TALENT_LANGUAGE_MAX_LENGTH))
  .max(TALENT_LANGUAGES_MAX);

/**
 * Raw cap on `categories` in a profile write (round 4 set 3; was 6). Ten
 * canonical values plus room for an old build's legacy duplicates; the
 * normalized list is what gets stored.
 */
export const TALENT_CATEGORIES_INPUT_MAX = 12;

/**
 * The profile write fields as a plain object. CreateTalentProfileInput and
 * UpdateTalentProfileInput are this object with the B1 cross-field rules on
 * top. Kept unrefined because a refined schema cannot be reshaped: in zod v3
 * `.superRefine()` returns ZodEffects (no `.partial()` / `.extend()`), and
 * zod v4 refuses `.extend()` on an object carrying refinements. Reshape this
 * one (`.pick()`, `.partial()`, `.shape`), then refine.
 */
export const TalentProfileFields = z.object({
  // QA 2026-11-02: bidi controls stripped, markup refused.
  displayName: SafeDisplayNameField(2, 80),
  // Phase 3 funnel: stage name collected at signup, distinct from the
  // User.fullName legal name. Display precedence (stageName || fullName)
  // is applied client-side when composing displayName.
  stageName: SafeNameField(2, 80).optional(),
  dob: z
    .string()
    .datetime()
    .refine((iso) => isAdultDob(iso), {
      message: `Talent must be at least ${TALENT_MIN_AGE_YEARS} years old`,
    }),
  // UX phase B3a: `gender` keeps the list shipped builds know; the new list
  // is `genderIdentity`, which wins when both come (they must agree:
  // refineTalentProfileData). A new build sends both.
  gender: z.enum(GenderValues),
  genderIdentity: z.enum(GenderIdentityValues).optional(),
  // Phase 3 wizard asks governorate only; city stays optional (stored as
  // '' when absent — the column is NOT NULL and views render it as-is).
  city: z.string().trim().min(1).optional(),
  // Q2.9: taxonomy key, localised client-side.
  governorate: z.enum(EgyptGovernorates),
  // Accepts legacy category values from shipped clients; always stores
  // canonical (min/max bound the RAW input — normalization may dedupe
  // two legacy values into one canonical, which is fine, so the stored list
  // never exceeds TalentCategoryValues.length).
  categories: z
    .array(z.enum(TalentCategoryInputValues))
    .min(1)
    .max(TALENT_CATEGORIES_INPUT_MAX)
    .transform((values) => normalizeTalentCategories(values)),
  // null clears the value (a profile edit that empties the field); leaving
  // the key out keeps the stored value, as before.
  heightCm: z.number().int().min(100).max(230).nullish(),
  weightKg: z.number().int().min(30).max(200).nullish(),
  languages: LanguageList.default([]),
  dialects: z.array(z.enum(DialectValues)).default([]),
  skills: SkillList.default([]),
  skillsDetailed: SkillsDetailedInput.optional(),
  openToTravel: z.boolean().default(false),
  // Nullable like the comp-card fields: a cleared bio must erase, not
  // round-trip as an empty string.
  bio: z.string().max(500).nullish(),
  socialLinks: SocialLinksInput.optional(),
  // Phase 4 comp-card attributes (complete-profile hub). Writing
  // travelReadiness also derives openToTravel server-side (readiness
  // beyond OWN_GOVERNORATE ⇒ open to travel) — old clients keep writing
  // openToTravel directly.
  ...CompCardAttributeFields,
  // Talent profile phase (B1).
  ...TalentProfileDataFields,
  // UX phase B3b.
  ...TalentMeasurementFields,
  // Design profile fields.
  ...TalentDesignFields,
});

export const CreateTalentProfileInput = TalentProfileFields.superRefine(
  (data, ctx) => refineTalentProfileData(data, ctx),
);
export type CreateTalentProfileInput = z.infer<typeof CreateTalentProfileInput>;

// `.partial()` alone is NOT safe here: zod v4 keeps a field's `.default()`
// through `.partial()`, so parsing `{bio}` on the mobile side emitted
// `{bio, skills: [], languages: [], dialects: [], openToTravel: false}` and
// a PATCH that touched one field silently WIPED the others (the backend
// applies every present key). zod v3 does not do this, so the backend
// contract looked fine in isolation. Re-declaring the four defaulted
// fields as plain optionals makes absence mean absence in both majors.
// Built from the unrefined TalentProfileFields, then refined, so the B1
// cross-field rules hold on PATCH too (refinements do not survive
// `.partial()` / `.extend()`).
export const UpdateTalentProfileInput = TalentProfileFields.partial()
  .extend({
    // Q1.9 (QA F-08): date of birth is set once. A PATCH that carries it used
    // to answer 200 and drop the field, so the client believed the edit saved.
    dob: z.undefined({ invalid_type_error: "dob is immutable" }),
    languages: LanguageList.optional(),
    dialects: z.array(z.enum(DialectValues)).optional(),
    skills: SkillList.optional(),
    openToTravel: z.boolean().optional(),
  })
  .superRefine((data, ctx) => refineTalentProfileData(data, ctx));
export type UpdateTalentProfileInput = z.infer<typeof UpdateTalentProfileInput>;

export const UpdateTalentPrivacyInput = z.object({
  // UX phase B3a: the new list, and the old APPLICATIONS_ONLY (stored as
  // sent; every rule treats it as HIDDEN).
  visibility: z.enum(ProfileVisibilityInputValues).optional(),
  hideAge: z.boolean().optional(),
  locationPrecision: z.enum(LocationPrecisionValues).optional(),
});
export type UpdateTalentPrivacyInput = z.infer<typeof UpdateTalentPrivacyInput>;

// =============================================================================
// Blocking with a reason (round 4 set 3, decision 7) —
// POST /v1/talents/me/block.
// -----------------------------------------------------------------------------
// Set-2 builds send `{ producerId }` only, so every new field is optional and
// the object is not strict (unknown keys are stripped, never refused). A note
// is required when the reason is OTHER. Every block, with or without a
// reason, runs the cascade in one transaction and answers 200 with
// BlockProducerResult (was 204, no body).
// =============================================================================

export const BlockProducerInput = z
  .object({
    /** Producer PROFILE id (unchanged). */
    producerId: z.string().trim().min(1),
    reason: z.enum(BlockReasonValues).optional(),
    note: z.string().trim().max(BLOCK_NOTE_MAX).optional(),
    alsoReport: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    if (value.reason === BLOCK_REASON_NEEDING_NOTE && !value.note) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["note"],
        message: `A note is required when the reason is ${BLOCK_REASON_NEEDING_NOTE}`,
      });
    }
  });
export type BlockProducerInput = z.infer<typeof BlockProducerInput>;

/** What the block changed. Counts are usually 0 on a repeat block. */
export const BlockProducerResult = z.object({
  /** SUBMITTED / SHORTLISTED applications on the producer's projects → WITHDRAWN. */
  withdrawnApplications: z.number().int().min(0),
  /** ISSUED offers from the producer → DECLINED. */
  declinedBookings: z.number().int().min(0),
  /**
   * Round 4 simplification 02: ACCEPTED bookings with the producer whose
   * shoot had not ended → CANCELLED (reason BLOCKED). Ones whose shoot
   * ended stay as they are, read only.
   */
  cancelledBookings: z.number().int().min(0),
  /** PENDING invitations from the producer → DECLINED. */
  declinedInvitations: z.number().int().min(0),
  /** Open threads between the two → closed (ARCHIVED). */
  closedThreads: z.number().int().min(0),
  /** Set when alsoReport filed a report, or matched an open one. */
  reportId: z.string().nullable(),
});
export type BlockProducerResult = z.infer<typeof BlockProducerResult>;

// =============================================================================
// Block preview (round 4 simplification 02) —
// GET /v1/talents/me/block-preview?producerId=…
// -----------------------------------------------------------------------------
// What a block on that producer would cancel if it ran now: the talent's
// ACCEPTED bookings with them whose shoot has not ended (the block cascade's
// own rule). The block sheet warns when the list is not empty. An unknown
// producer id gives an empty list, never an error.
// =============================================================================

export const BlockPreviewQuery = z.object({
  /** Producer PROFILE id, as for POST /v1/talents/me/block. */
  producerId: z.string().trim().min(1),
});
export type BlockPreviewQuery = z.infer<typeof BlockPreviewQuery>;

export const BlockPreviewBooking = z.object({
  bookingId: z.string(),
  projectTitle: z.string(),
  roleTitle: z.string(),
  shootStart: z.string().datetime().nullable(),
  shootEnd: z.string().datetime().nullable(),
});
export type BlockPreviewBooking = z.infer<typeof BlockPreviewBooking>;

export const BlockPreviewResult = z.object({
  producerId: z.string(),
  /** The bookings a block would cancel now, soonest shoot first. */
  cancelsBookings: z.array(BlockPreviewBooking),
});
export type BlockPreviewResult = z.infer<typeof BlockPreviewResult>;

// =============================================================================
// BlockedProducerList — N-07 Blocked accounts (GET /v1/talents/me/blocks).
// -----------------------------------------------------------------------------
// The talent's own block list, newest block first, so they can undo one.
// Only what a row needs to be recognised: company name, type, logo and the
// verified check. No contact details (website, city, the producer's user)
// ever ride this payload. Producers whose account was deleted are left out:
// there is no one left to recognise.
// =============================================================================

/**
 * Most producers one talent can block. POST /talents/me/block answers 409
 * TALENT_BLOCK_LIMIT past it, so every block in force fits in the list and
 * can be seen and undone there.
 */
export const BLOCKED_PRODUCERS_MAX = 200;

/** The block list returns every block, so its cap is the blocking cap. */
export const BLOCKED_PRODUCERS_LIST_MAX = BLOCKED_PRODUCERS_MAX;

export const BlockedProducerView = z.object({
  producerId: z.string(),
  companyName: z.string(),
  companyType: z.string(),
  logoUrl: z.string().nullable(),
  verified: z.boolean(),
});
export type BlockedProducerView = z.infer<typeof BlockedProducerView>;

export const BlockedProducerList = z.object({
  items: z.array(BlockedProducerView).max(BLOCKED_PRODUCERS_LIST_MAX),
});
export type BlockedProducerList = z.infer<typeof BlockedProducerList>;

// =============================================================================
// TalentSearchQuery — producer-side talent browse, Sprint 3.
// -----------------------------------------------------------------------------
// Optional facets (category / gender / governorate) + cursor pagination.
// Skill-based + dialect-based ranking lands in Sprint 4 with the matching
// algorithm; for now this is a chronological list filtered by hard facets.
// =============================================================================
/** Longest name query the talent search accepts. */
export const TALENT_SEARCH_QUERY_MAX = 60;

// -----------------------------------------------------------------------------
// Talent search phase: the 11 filters. Every key below is optional, and a
// request without the new keys answers as before, so shipped builds keep
// working. Keys marked repeatable may be sent several times (`?k=a&k=b`, or
// `?k[]=a&k[]=b`); one value works as it always did. Filters combine with AND.
// -----------------------------------------------------------------------------

/** Most skills a search asks for. */
export const TALENT_SEARCH_SKILLS_MAX = 10;
/** The height filter's bounds, whole cm. */
export const TALENT_SEARCH_HEIGHT_MIN_CM = 100;
export const TALENT_SEARCH_HEIGHT_MAX_CM = 230;
/** The live count's ceiling: the app shows it as "99+". */
export const TALENT_COUNT_CAP = 100;
/** Most "drop this filter" suggestions a zero count carries. */
export const TALENT_COUNT_SUGGESTIONS_MAX = 3;

/**
 * A repeatable query key as a list: one value (`?k=a`) or several. Past 20
 * repeats the query parser hands over an object keyed "0", "1", …, read back
 * here in order. Anything else is left for the schema to refuse.
 */
export function queryList(value: unknown): unknown {
  if (value === undefined || Array.isArray(value)) return value;
  if (typeof value === "string") return [value];
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length > 0 && entries.every(([key]) => /^\d+$/.test(key))) {
      return entries
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([, item]) => item);
    }
  }
  return value;
}

/** A repeatable key: 1 to `max` values, each once. */
export function repeatableQuery<T extends z.ZodTypeAny>(item: T, max: number) {
  return z.preprocess(
    queryList,
    z
      .array(item)
      .min(1)
      .max(max)
      .transform((values): z.output<T>[] => [...new Set(values)])
      .optional(),
  );
}

/** A switch sent only as `true`; anything else is refused. */
export const QueryTrue = z.enum(["true"]).transform((): true => true);

/** `freeFrom`: a Cairo calendar day, today or later. */
export const SearchFreeFromField = z
  .string()
  .refine(isCalendarDay, "freeFrom must be a calendar day, YYYY-MM-DD")
  .refine(
    // One issue per bad value: a non-date already failed above.
    (day) => !isCalendarDay(day) || day >= toPlatformDay(new Date()),
    "freeFrom must be today or later (Cairo)",
  );

/**
 * The search's filters, shared by the search and the count. Exported for
 * `.extend`; parse with TalentSearchQuery or TalentCountQuery, which add the
 * range checks.
 */
export const TalentSearchFilterFields = z.object({
  // Repeatable (talent search phase): any of them. Legacy values are
  // accepted; MODEL still finds every modeling kind.
  category: repeatableQuery(TalentCategoryField, TalentCategoryValues.length),
  // UX phase B3a: either list (talentGendersFound: OTHER finds everyone
  // the `gender` key shows as OTHER; PREFER_NOT_TO_SAY also finds OTHER).
  gender: z.enum(StoredGenderValues).optional(),
  // Repeatable (talent search phase): any of them. A talent who shows only
  // their governorate (locationPrecision GOVERNORATE) is found by it as
  // anyone else; their city stays null on every row, maybe rows included.
  governorate: repeatableQuery(
    z.enum(EgyptGovernorates),
    EgyptGovernorates.length,
  ),
  // Inclusive age range (years). The repo converts these to dob bounds
  // server-side using the current date. Both optional; either / both /
  // neither are valid. Min/max bound mirrors the talent intake form.
  ageMin: z.coerce.number().int().min(13).max(99).optional(),
  ageMax: z.coerce.number().int().min(13).max(99).optional(),
  // True = restrict to talents whose openToTravel flag is set. Absent
  // means no restriction (both willing-to-travel and not are returned).
  openToTravel: z.coerce.boolean().optional(),
  // Name search: matches the display name or the stage name, any case,
  // anywhere in the name. Trimmed; blank is treated as absent. Talent
  // search phase: Arabic spelling variants count as one letter (alef forms,
  // alef maksura and yeh, teh marbuta and heh), as in message search. It
  // never reads the city, shown or hidden, so a hidden city can't be probed.
  q: z
    .string()
    .trim()
    .max(TALENT_SEARCH_QUERY_MAX)
    .optional()
    .transform((v) => (v ? v : undefined)),
  // UX phase B3a: look filters (exact; a talent with no value does not
  // match) and level filters (a rung of the scale; matches a talent with a
  // pick on that scale at that rung or higher). Talent search phase: build
  // and hairColor are repeatable, any of them.
  eyeColor: z.enum(EyeColorValues).optional(),
  hairColor: repeatableQuery(z.enum(HairColorValues), HairColorValues.length),
  build: repeatableQuery(z.enum(BodyBuildValues), BodyBuildValues.length),
  clothingSize: z.enum(ClothingSizeValues).optional(),
  languageLevel: SkillLevelCriteriaFields.languageLevel.optional(),
  experienceLevel: SkillLevelCriteriaFields.experienceLevel.optional(),
  professionalLevel: SkillLevelCriteriaFields.professionalLevel.optional(),
  licenceLevel: SkillLevelCriteriaFields.licenceLevel.optional(),
  stuntLevel: SkillLevelCriteriaFields.stuntLevel.optional(),
  accentLevel: SkillLevelCriteriaFields.accentLevel.optional(),
  // --- Talent search phase: new filters ---------------------------------
  // Stored skill values (TalentProfile.skills): must have all. An unknown
  // value finds no one, with no error.
  skills: repeatableQuery(
    z.string().trim().min(1).max(TALENT_SKILL_MAX_LENGTH),
    TALENT_SEARCH_SKILLS_MAX,
  ),
  // Must have all. A language matches the profile's languages list (the
  // name in any case, or its two-letter code) or a pick of that language's
  // skill (Arabic has none).
  languages: repeatableQuery(
    z.enum(TalentSearchLanguageValues),
    TalentSearchLanguageValues.length,
  ),
  // Stored dialect values: must have all.
  dialects: repeatableQuery(z.enum(DialectValues), DialectValues.length),
  // Whole cm, both ends included; either may be left out.
  heightMin: z.coerce
    .number()
    .int()
    .min(TALENT_SEARCH_HEIGHT_MIN_CM)
    .max(TALENT_SEARCH_HEIGHT_MAX_CM)
    .optional(),
  heightMax: z.coerce
    .number()
    .int()
    .min(TALENT_SEARCH_HEIGHT_MIN_CM)
    .max(TALENT_SEARCH_HEIGHT_MAX_CM)
    .optional(),
  // Free on that day, going by the profile's availability (not bookings):
  // open, or limited / not available with a date on or before it.
  freeFrom: SearchFreeFromField.optional(),
  // Only `true`: has a live showreel (TalentSearchRow.reel non-null).
  hasReel: QueryTrue.optional(),
});

/** ageMin ≤ ageMax and heightMin ≤ heightMax, when both are sent. */
export function refineSearchRanges(
  q: {
    ageMin?: number;
    ageMax?: number;
    heightMin?: number;
    heightMax?: number;
  },
  ctx: z.RefinementCtx,
): void {
  if (q.ageMin !== undefined && q.ageMax !== undefined && q.ageMin > q.ageMax) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "ageMin must be ≤ ageMax",
      path: ["ageMin"],
    });
  }
  if (
    q.heightMin !== undefined &&
    q.heightMax !== undefined &&
    q.heightMin > q.heightMax
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "heightMin must be ≤ heightMax",
      path: ["heightMin"],
    });
  }
}

export const TalentSearchQuery = TalentSearchFilterFields.extend({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  // Talent search phase. Left out: the order the search always had.
  sort: z.enum(TalentSearchSortValues).optional(),
  // Talent search phase: also list the maybe rows (a blank
  // height, build, hair color or free-from date) after every exact match.
  // Their rows carry `missing`.
  includeMaybe: QueryTrue.optional(),
}).superRefine(refineSearchRanges);
export type TalentSearchQuery = z.infer<typeof TalentSearchQuery>;

/** GET /v1/talents/count: the search's filters, no paging or order. */
export const TalentCountQuery = TalentSearchFilterFields.extend({
  // Only `true`: when both counts are 0, name up to three filters to drop.
  suggest: QueryTrue.optional(),
}).superRefine(refineSearchRanges);
export type TalentCountQuery = z.infer<typeof TalentCountQuery>;

/** One "drop this filter" suggestion of a zero count. */
export const TalentCountSuggestion = z.object({
  filter: z.enum(TalentCountFilterValues),
  // Set for skills, languages and dialects: the one value to drop. Absent:
  // the whole filter (both ends of a range) is dropped.
  value: z.string().optional(),
  // Exact matches without it, at most TALENT_COUNT_CAP.
  count: z.number().int().min(1).max(TALENT_COUNT_CAP),
});
export type TalentCountSuggestion = z.infer<typeof TalentCountSuggestion>;

export const TalentCountResult = z.object({
  // Each counted up to TALENT_COUNT_CAP (100, shown as "99+").
  exact: z.number().int().min(0).max(TALENT_COUNT_CAP),
  maybe: z.number().int().min(0).max(TALENT_COUNT_CAP),
  // Only with suggest=true and both counts 0; biggest first, never a 0.
  without: z
    .array(TalentCountSuggestion)
    .max(TALENT_COUNT_SUGGESTIONS_MAX)
    .optional(),
});
export type TalentCountResult = z.infer<typeof TalentCountResult>;

// Round 4 set 3: showreel summary on a talent search row.
export const TalentSearchReel = z.object({
  // Whole seconds, rounded from the stored durationMs.
  durationSec: z.number().int().nonnegative().nullable(),
});
export type TalentSearchReel = z.infer<typeof TalentSearchReel>;

// Compact row shape for producer-side talent search results. Strictly
// smaller than TalentPublicView — drops bio (500 chars), the media
// gallery, full skills/languages/dialects arrays. The full profile
// loads when the producer drills into a row.
export const TalentSearchRow = z.object({
  id: z.string(),
  displayName: z.string(),
  primaryPhotoUrl: z.string().url().nullable(),
  categories: z.array(z.enum(TalentCategoryValues)),
  // Age is bucketed (e.g. '25-34') instead of exact for privacy parity
  // with the public view; null when hideAge or isMinor.
  ageBucket: z.string().nullable(),
  governorate: z.string(),
  // City masked to null when locationPrecision = GOVERNORATE.
  city: z.string().nullable(),
  heightCm: z.number().int().nullable(),
  lastActiveBucket: z.enum(["today", "this_week", "this_month", "older"]),
  verified: z.boolean(),
  // Cached reputation. Null avg until the first rating lands (count 0)
  // so clients can hide the stars instead of showing a fake 0.0.
  ratingAvg: z.number().nullable(),
  ratingCount: z.number().int(),
  // Round 4 set 3: the talent's active showreel, so a search tile can mark
  // "has a reel" and show its length. Null when there is no showreel video;
  // durationSec is null when the upload never reported a duration. Optional
  // on the wire so a client parsing rows from an older server still works.
  reel: TalentSearchReel.nullable().optional(),
  // Talent profile phase (B4): ready per tab, from the stored readiness.
  tabReady: TabReadyView.optional(),
  // UX phase B7: true on a guardian-managed child profile; ABSENT otherwise.
  guardianManaged: z.literal(true).optional(),
  // Talent search phase: on a maybe row only (includeMaybe), the
  // filtered details this talent left blank. Exact matches have no key.
  missing: z.array(z.enum(TalentSearchMissingValues)).min(1).optional(),
});
export type TalentSearchRow = z.infer<typeof TalentSearchRow>;

// Talent profile phase (B4): with a category that opens a profile tab, ready
// talent come first. A talent whose readiness changes mid-scroll can repeat
// or be missed, like any keyset feed whose sort key changes; clients dedupe
// rows by id.
export const TalentSearchResult = z.object({
  items: z.array(z.lazy(() => TalentSearchRow)),
  nextCursor: z.string().nullable(),
});
export type TalentSearchResult = {
  items: TalentSearchRow[];
  nextCursor: string | null;
};

export const TalentPublicView = z.object({
  id: z.string(),
  displayName: z.string(),
  stageName: z.string().nullable(),
  // Public share slug (onset.app/p/{slug}); null only for rows created
  // before the Phase 4 backfill ran (should not happen in practice).
  slug: z.string().nullable(),
  bio: z.string().nullable(),
  categories: z.array(z.enum(TalentCategoryValues)),
  skills: z.array(z.string()),
  // Structured picks [{skill, level?}] — canonical Arabic values. Bad
  // historical jsonb degrades to [] in the mapper, never 500s a profile.
  skillsDetailed: z.array(SkillPick),
  languages: z.array(z.string()),
  dialects: z.array(z.enum(DialectValues)),
  heightCm: z.number().int().nullable(),
  // Every audience: a casting attribute, not a health field. The producer
  // invite sheet reads it to flag roles cast for another gender.
  // UX phase B3a: the list shipped builds know (NON_BINARY and
  // PREFER_NOT_TO_SAY read OTHER here); the new list is genderIdentity.
  gender: z.enum(GenderValues),
  genderIdentity: z.enum(GenderIdentityValues).optional(),
  governorate: z.string(),
  city: z.string().nullable(),
  age: z.number().int().nullable(),
  ageBucket: z.string().nullable(),
  primaryPhotoUrl: z.string().url().nullable(),
  verified: z.boolean(),
  // ON-SET Phase 6 — government-ID verification. Non-null once a human
  // reviewer approved a NATIONAL_ID or PASSPORT submission.
  idVerifiedAt: z.string().datetime().nullable(),
  // Talent referral program: true once three people this talent invited
  // got ID-verified. A badge only; never used in search ranking.
  foundingTalent: z.boolean(),
  // Filled trust slots out of TRUST_LADDER_MAX (email, completeness,
  // guardian consent, government ID). Computed server-side by
  // buildVerifiedCount, the one table behind the number.
  verifiedCount: z.number().int().min(0).max(TRUST_LADDER_MAX),
  completeness: z.number().int().min(0).max(100),
  lastActiveBucket: z.enum(["today", "this_week", "this_month", "older"]),
  openToTravel: z.boolean(),
  // Cached reputation (see TalentSearchRow note on null semantics).
  ratingAvg: z.number().nullable(),
  ratingCount: z.number().int(),
  // Share of ratings scoring ≥4, 0–100. Null until ratingCount reaches
  // RATING_RECOMMEND_MIN_COUNT (a single 5-star must not read "100%").
  recommendPct: z.number().int().nullable(),
  // Ordered public gallery (IMAGE + VIDEO). Sorted by talent-controlled
  // position. Only present on single-profile reads — search rows never
  // carry it.
  media: z.array(MediaAssetView),
  // Ordered external profiles rendered as an icon row.
  socialLinks: z.array(SocialLink),
  // Self-added external credits (disclaimered section, newest first).
  externalCredits: z.array(ExternalCreditView),
  // Completeness v2: stable keys (shared/constants/completeness.ts) for
  // whatever the profile is still missing, ordered by weight desc.
  // Clients localize; unknown keys must be tolerated (forward-compat).
  // Owner only: [] for every other audience.
  missingItems: z.array(z.string()),
  // Phase 4 comp-card attributes — self-declared, public by product
  // decision (mirrors the prototype's public comp-card + spec grid).
  // weightKg: owner, admins and verified producers only; null otherwise.
  weightKg: z.number().int().nullable(),
  skinTone: z.enum(SkinToneValues).nullable(),
  clothingSize: z.enum(ClothingSizeValues).nullable(),
  shoeSizeEu: z.number().int().nullable(),
  hairColor: z.enum(HairColorValues).nullable(),
  hairTexture: z.enum(HairTextureValues).nullable(),
  hairLength: z.enum(HairLengthValues).nullable(),
  eyeColor: z.enum(EyeColorValues).nullable(),
  hasTattoo: z.boolean().nullable(),
  tattooLocation: z.string().nullable(),
  eyewear: z.enum(EyewearValues).nullable(),
  hasBraces: z.boolean().nullable(),
  isUnionMember: z.boolean().nullable(),
  hasPassport: z.boolean().nullable(),
  // UX phase B3a: as stored, the old INTERNATIONAL included (reads
  // ALL_EGYPT); a build without SELECTED_GOVERNORATES shows no choice.
  travelReadiness: z.enum(TravelReadinessInputValues).nullable(),
  // UX phase B3a: optional so a client parsing an older server still works.
  // Shared like travelReadiness / clothingSize.
  travelGovernorates: z.array(z.string()).optional(),
  build: z.enum(BodyBuildValues).nullable().optional(),
  fears: z.array(z.string()),
  lookChanges: z.array(z.string()),
  // Owner view only (profile phase B2): the keys are ABSENT for every other
  // audience, producers and admins included (they were null before).
  bloodType: z.enum(BloodTypeValues).nullable().optional(),
  maritalStatus: z.enum(MaritalStatusValues).nullable().optional(),
  educationLevel: z.enum(EducationLevelValues).nullable().optional(),
  allergies: z.string().nullable().optional(),
  scars: z.string().nullable(),
  // QA 2026-11-02: an admin hid this profile (reversible). Owner view only;
  // the keys are ABSENT for everyone else (N-6 allow-list), who cannot open
  // a hidden profile anyway.
  hiddenAt: z.string().datetime().nullable().optional(),
  hiddenReason: z.string().nullable().optional(),
  // Owner view only: the producer profile ids this talent blocked, for the
  // Blocked list and the thread Block/Unblock toggle. The key is ABSENT
  // (not empty) for every other audience — a producer must never learn
  // who else a talent blocked.
  blockedProducerIds: z.array(z.string()).optional(),
  // Owner view only (P-10 Share & visibility): who can see the profile, so
  // the screen opens on the current choice. ABSENT for every other audience.
  // UX phase B3a: as stored; APPLICATIONS_ONLY (an old build's choice) reads
  // HIDDEN.
  visibility: z.enum(ProfileVisibilityInputValues).optional(),
  // Owner view only (P-10): the stored privacy settings, so the switches open
  // on the current state. `hideAge` is the talent's own choice; minors' age is
  // hidden whatever it says, which `ageAlwaysHidden` tells the screen so it
  // can show the switch locked on. ABSENT for every other audience.
  hideAge: z.boolean().optional(),
  ageAlwaysHidden: z.boolean().optional(),
  locationPrecision: z.enum(LocationPrecisionValues).optional(),
  // Talent profile phase (B1). Optional on the wire so a client parsing an
  // older server still works. Every audience: playing age, training,
  // notOpenTo, availability. recentBrands: see RecentBrandView.
  // chestCm / waistCm / hipsCm: the weightKg rule (owner, admins and
  // verified producers; null otherwise). availabilityStatus is the effective
  // value: a BUSY whose busyUntil day has passed reads OPEN, busyUntil null.
  playingAgeMin: z.number().int().nullable().optional(),
  playingAgeMax: z.number().int().nullable().optional(),
  training: z.array(TrainingEntry).optional(),
  recentBrands: z.array(RecentBrandView).optional(),
  notOpenTo: z.array(z.string()).optional(),
  chestCm: z.number().int().nullable().optional(),
  waistCm: z.number().int().nullable().optional(),
  hipsCm: z.number().int().nullable().optional(),
  availabilityStatus: z.enum(AvailabilityStatusValues).optional(),
  // UX phase B3a: busyUntil is kept for old builds: the day before
  // availableFrom, or null.
  busyUntil: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  // UX phase B3a: the effective day the talent is open again (null when
  // there is none, or once it has come; the status then reads OPEN).
  availableFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  // UX phase B3b: inseam and shoulders follow chest / waist / hips (owner,
  // admins and verified producers; null otherwise); topSize follows
  // clothingSize (every audience). voiceSample is the live voice sample or
  // null, for every audience that gets `media` (it is never in `media`).
  inseamCm: z.number().int().nullable().optional(),
  shouldersCm: z.number().int().nullable().optional(),
  topSize: z.enum(ClothingSizeValues).nullable().optional(),
  voiceSample: MediaAssetView.nullable().optional(),
  // Design profile fields (docs/ux-phase/B9-design-profile-fields.md),
  // optional on the wire. nationality: the owner and casting viewers only
  // (null for everyone else); the rest go to every audience.
  nationality: z.string().nullable().optional(),
  facialHair: z.enum(FacialHairValues).nullable().optional(),
  remoteWork: z.boolean().nullable().optional(),
  workSchedule: z.enum(WorkScheduleValues).nullable().optional(),
  actingExperience: z.enum(ExperienceLevelValues).nullable().optional(),
  commercialExperience: z.enum(ExperienceLevelValues).nullable().optional(),
  modelingExperience: z.enum(ExperienceLevelValues).nullable().optional(),
  specializations: z.array(z.enum(TalentSpecializationValues)).optional(),
  actingGenres: z.array(z.enum(ActingGenreValues)).optional(),
  rolePreferences: z.array(z.enum(RolePreferenceValues)).optional(),
  modelingPreferences: z.array(z.enum(ModelingPreferenceValues)).optional(),
  onCameraSpeaking: z.boolean().nullable().optional(),
  preferredIndustries: z.array(z.enum(IndustryValues)).optional(),
  contentTypes: z.array(z.enum(ContentTypeValues)).optional(),
  // Talent profile phase (B4). Owner only: `readiness` (live computed, the
  // talent's tabs in tab order) and `sectionsSavedAt`. CASTING (producers and
  // admins) only: `tabReady`, from the stored readiness. ABSENT for every
  // other audience; PUBLIC never gets tabReady (a ranking signal).
  readiness: z.array(ProfileTabReadiness).optional(),
  sectionsSavedAt: SectionsSavedAtView.optional(),
  tabReady: TabReadyView.optional(),
  // Owner view only (round 4 set 3, decision 5): the one-time prompts to
  // show, at most one per session, the app's choice. MODELING_KIND while the
  // categories hold MODEL; VOICE_ACTING_BACK for talents flagged at the
  // release who still lack VOICE_OVER. Each is one-time: once answered (a
  // categories write that resolves it) or dismissed
  // (POST /v1/talents/me/prompts/:prompt/dismiss) it never comes back, even
  // if a later write brings MODEL back or drops VOICE_OVER. ABSENT for every
  // other audience; a missing key also means a pre-set-3 server.
  pendingPrompts: z.array(z.enum(TalentPromptValues)).optional(),
  // Talent profile phase (B5): has the viewing producer saved this talent?
  // Present (true or false) only when the viewer is a producer; ABSENT for
  // the owner, anonymous readers, other talents and admins.
  saved: z.boolean().optional(),
  // UX phase B3a (app step 4b): would the anonymous read of this profile
  // (GET /v1/public/talents/:id, the share link) open right now? True only
  // for a PUBLIC profile that is not deleted, hidden by moderation, or a
  // minor without approved guardian consent. Present on producer and admin
  // reads, so the app can offer Share; ABSENT for the owner (who has
  // `visibility`), anonymous readers and other talents. Never says why not.
  shareable: z.boolean().optional(),
  // UX phase B7: a child's profile managed by its guardian's account. True on
  // the owner and casting (producer, admin) views of such a profile; ABSENT
  // on every other profile. Its idVerifiedAt is the guardian's verification.
  guardianManaged: z.literal(true).optional(),
  // UX phase B7, owner view of a guardian-managed profile only: the
  // guardian's name as given at setup, and the consent state (APPROVED once
  // the guardian's own ID verification is approved; only then does the
  // profile reach verified producers).
  guardianName: z.string().optional(),
  guardianConsentStatus: z.enum(VerificationStatusValues).optional(),
});
export type TalentPublicView = z.infer<typeof TalentPublicView>;

/** `:prompt` of POST /v1/talents/me/prompts/:prompt/dismiss. */
export const TalentPromptParam = z.enum(TalentPromptValues);
