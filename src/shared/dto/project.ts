import { z } from "zod";

import { ErrorCodes } from "../errors/codes";
import { EgyptGovernorates, MajorCities } from "../taxonomy/egypt";
import { ProjectTypeKeyField } from "../taxonomy/project-types";
import {
  BodyBuildValues,
  ClothingSizeValues,
  DialectValues,
  EyeColorValues,
  GenderValues,
  HairColorValues,
  PayStatusValues,
  ProjectPermissionValues,
  ProjectStatusValues,
  ProjectTypeValues,
  RoleAgeGroupValues,
  RoleGenderValues,
  RolePayStatusValues,
  ShootModeValues,
  ShootModes,
  TalentCategoryValues,
  type ShootMode,
} from "../enums";

import { TalentCategoryField } from "./category";
import { ISSUE_APP_CODE_PARAM, addCodedIssue } from "./common";
import { actionConsentsInput } from "./consent";
import { MEDIA_ALLOWED_IMAGE_TYPES, MEDIA_MAX_IMAGE_BYTES } from "./media";
import { SkillLevelCriteriaFields } from "./skill-level-criteria";

// =============================================================================
// Phase 2 — Projects & Roles DTOs.
// -----------------------------------------------------------------------------
// Convention follows verification.ts: Zod schema + z.infer type share the
// same exported name. View shapes always serialize Date as ISO datetime
// strings; nullable fields use .nullable() not .optional().
// =============================================================================

// Single-language fields. Whatever the producer types is what we store —
// Arabic, English, or mixed. RN's Text auto-detects writing direction from
// the rendered string, so no extra tagging is needed at the data layer.
const Title = z.string().trim().min(2).max(120);
const Description = z.string().trim().min(10).max(5000);
// QA 2026-11-02: city is a taxonomy value too (the app picks it from
// MajorCities), never free text — free text was a public field nobody
// redacted. Shape-checked here, membership in `refineCity` so the error
// carries PROJECT_CITY_INVALID instead of a generic enum message.
const City = z.string().trim().min(1).max(80);
// Q2.9 (QA P-38/V-05/V-06/T-07): a governorate is a key from the taxonomy,
// not free text. Clients localise the label.
const Governorate = z.enum(EgyptGovernorates);

/** Every city the taxonomy knows, across all governorates. */
const TAXONOMY_CITIES: ReadonlySet<string> = new Set(
  Object.values(MajorCities).flat(),
);

/**
 * A taxonomy city — and, when the governorate is known, one of ITS cities.
 * Exported for the service, which re-checks against merged DB state when a
 * patch moves only one of the two.
 */
export function isProjectCityValid(
  city: string,
  governorate?: string | null,
): boolean {
  if (!TAXONOMY_CITIES.has(city)) return false;
  if (!governorate) return true;
  const cities = MajorCities[governorate as keyof typeof MajorCities];
  return cities !== undefined && cities.includes(city);
}

function refineCity(
  d: { city?: string; governorate?: string },
  ctx: z.RefinementCtx,
): void {
  if (d.city === undefined) return;
  if (!isProjectCityValid(d.city, d.governorate)) {
    addCodedIssue(
      ctx,
      ["city"],
      ErrorCodes.PROJECT_CITY_INVALID,
      "city must be a city of the project's governorate",
    );
  }
}

// ON-SET Phase 8 — the street address of the shoot.
//
// This is the one field on a project that is NOT public. City and governorate
// are casting information ("can I get there?"); a street address is where a
// named person will physically be on a known date, and publishing it on an
// open feed is a safety problem, not a privacy preference. It is therefore
// absent from every public and discovery read and revealed only to a talent
// holding an ACCEPTED booking on the project — see the reveal note on
// BookingRolePreview.addressLine.
const AddressLine = z.string().trim().min(1).max(300);

// =============================================================================
// Cover image (ON-SET Phase 9).
// -----------------------------------------------------------------------------
// A cover is producer-uploaded and PUBLIC, so it needs review before anyone
// sees it. It does not get a queue of its own: `coverKey` rides
// UpdateProjectInput, which is DRAFT/REJECTED-only, so a cover can only be
// set on a project that has not been approved yet — and the admin who
// approves the project is looking at the cover when they do. Editing a
// REJECTED project already bumps it back to DRAFT, so a swapped cover is
// re-reviewed rather than slipped past. A PUBLISHED project's cover is
// frozen for the same reason its roles are.
//
// The client hands back the KEY it was given, never a URL. The server is the
// only thing that turns a key into a public URL, so no client can persist a
// link to an object it did not upload through the presign it was granted.
// =============================================================================
export const PROJECT_COVER_KEY_SEGMENT = "cover";

export const CreateProjectCoverUrlInput = z.object({
  contentType: z.enum(MEDIA_ALLOWED_IMAGE_TYPES),
  sizeBytes: z.number().int().positive().max(MEDIA_MAX_IMAGE_BYTES),
});
export type CreateProjectCoverUrlInput = z.infer<
  typeof CreateProjectCoverUrlInput
>;

/**
 * Deliberately has no `publicUrl` field, and must never gain one — the same
 * rule the verification presign carries. A client that receives a public URL
 * will store it; the only path from key to stored URL runs through the
 * server, which is what makes the ownership check unbypassable.
 */
export const ProjectCoverUrlView = z.object({
  key: z.string(),
  uploadUrl: z.string().url(),
  // The PUT must carry exactly the Content-Type the URL was signed for, or
  // the object store rejects it. Handing the headers back means the client
  // never has to reconstruct them and get it subtly wrong.
  headers: z.record(z.string()),
  expiresAt: z.string().datetime(),
});
export type ProjectCoverUrlView = z.infer<typeof ProjectCoverUrlView>;

// =============================================================================
// CreateProjectInput — opens a DRAFT.
// Title + description required; shoot dates optional at create-time so
// producers can scaffold a project before knowing the schedule. .refine
// guarantees shootEnd >= shootStart when both are set.
// Q1.5 (QA P-18): shoot dates cannot point at the past. "Past" allows
// one day of slack so a date typed as local midnight in Cairo (UTC+2/+3)
// is never rejected as "yesterday" by a UTC server.
//
// Production round 4 (G): the apply deadline is no longer judged here. Its
// rules are Cairo calendar days (not before today, not after the shoot-start
// day), coded PROJECT_APPLY_DEADLINE_PAST / _AFTER_SHOOT, and on an update
// they run only when the deadline or shoot start actually changes — which
// needs the stored row, so the service checks them (apply-deadline.rules.ts).
export const SCHEDULE_PAST_GRACE_MS = 24 * 60 * 60 * 1000;
export function isNotInThePast(iso: string, now: number = Date.now()): boolean {
  return new Date(iso).getTime() >= now - SCHEDULE_PAST_GRACE_MS;
}
const SCHEDULE_FIELDS = ["shootStart", "shootEnd"] as const;
function refineScheduleNotPast(
  d: {
    shootStart?: string | null;
    shootEnd?: string | null;
  },
  ctx: z.RefinementCtx,
): void {
  for (const field of SCHEDULE_FIELDS) {
    const value = d[field];
    if (typeof value === "string" && !isNotInThePast(value)) {
      // QA 2026-11-02: coded, so the app shows its own copy rather than
      // this English string.
      addCodedIssue(
        ctx,
        [field],
        ErrorCodes.PROJECT_DATE_IN_PAST,
        `${field} cannot be in the past`,
      );
    }
  }
}

// =============================================================================
// Shoot days + map pin (production round 1, decisions 2 and 3).
// -----------------------------------------------------------------------------
// shootMode RANGE: the shoot is every day from shootStart to shootEnd, and
// shootDays is empty. shootMode DAYS: the shoot is exactly `shootDays`
// (calendar days, `YYYY-MM-DD`), and shootStart/shootEnd are DERIVED as the
// first/last day — the client may omit them, and whatever it sends is
// overwritten. Keeping the window in both modes means every sweep that reads
// shootStart/shootEnd (deadline cron, hub, discover filters) keeps working;
// only day-sensitive readers (conflicts, shoot-day reminders) read the list.
//
// A derived bound is the day at T00:00:00.000Z — the same encoding the
// mobile DateField has always sent, so a DAYS project's window reads exactly
// like a RANGE project's.
//
// lat/lng are the map pin and are exactly as private as addressLine: owner
// and admins via ProjectView, a talent only once they hold an ACCEPTED
// booking. Never on a public or discovery read.
// =============================================================================
export const SHOOT_DAYS_MAX = 60;
const SHOOT_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day in `YYYY-MM-DD` form (rejects 2026-02-30). */
export function isShootDay(value: string): boolean {
  if (!SHOOT_DAY_PATTERN.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

/** The instant a derived shootStart/shootEnd is stored at for `day`. */
export function shootDayToIso(day: string): string {
  return `${day}T00:00:00.000Z`;
}

/** Sorted, de-duplicated copy — the canonical stored form. */
export function normalizeShootDays(days: readonly string[]): string[] {
  return [...new Set(days)].sort();
}

const ShootDay = z.string().refine(isShootDay, {
  message: "shootDays entries must be YYYY-MM-DD dates",
});
const ShootDays = z
  .array(ShootDay)
  .max(SHOOT_DAYS_MAX)
  .refine((days) => new Set(days).size === days.length, {
    message: "shootDays must not repeat a day",
  });
const Latitude = z.number().min(-90).max(90);
const Longitude = z.number().min(-180).max(180);

interface ShootScheduleFields {
  shootMode?: ShootMode;
  shootDays?: string[];
  shootStart?: string | null;
  shootEnd?: string | null;
}

/**
 * Apply the DAYS-mode derivation: sort the days and overwrite
 * shootStart/shootEnd with the first/last. RANGE (or no mode in the patch)
 * passes through untouched. Pure and idempotent — the schema runs it on
 * parse and the service runs it again on write.
 */
export function deriveShootWindow<T extends ShootScheduleFields>(input: T): T {
  if (input.shootMode !== ShootModes.Days || !input.shootDays?.length) {
    return input;
  }
  const days = normalizeShootDays(input.shootDays);
  return {
    ...input,
    shootDays: days,
    shootStart: shootDayToIso(days[0]),
    shootEnd: shootDayToIso(days[days.length - 1]),
  };
}

/** Mode/day consistency within one body. */
function refineShootMode(d: ShootScheduleFields, ctx: z.RefinementCtx): void {
  if (d.shootDays !== undefined && d.shootMode === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["shootMode"],
      message: "shootMode is required when shootDays is sent",
    });
  }
  if (d.shootMode === ShootModes.Days && !d.shootDays?.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["shootDays"],
      message: "shootDays is required when shootMode is DAYS",
    });
  }
  if (d.shootMode === ShootModes.Range && (d.shootDays?.length ?? 0) > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["shootDays"],
      message: "shootDays must be empty when shootMode is RANGE",
    });
  }
}

/**
 * Round 4 set 3 (contract §3.3): a new project names its type — `typeKey`
 * (preferred) or the legacy `type` set-2 builds send. Neither is a 400; when
 * both come, `typeKey` wins, as on update (the service reads it first).
 */
function refineProjectTypeRequired(
  d: { type?: unknown; typeKey?: unknown },
  ctx: z.RefinementCtx,
): void {
  if (d.type === undefined && d.typeKey === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["typeKey"],
      message: "typeKey (or the legacy type) is required",
    });
  }
}

/** lat and lng travel together: both set, both null, or both omitted. */
function refineLatLngPair(
  d: { lat?: number | null; lng?: number | null },
  ctx: z.RefinementCtx,
): void {
  const latState =
    d.lat === undefined ? "absent" : d.lat === null ? "null" : "set";
  const lngState =
    d.lng === undefined ? "absent" : d.lng === null ? "null" : "set";
  if (latState !== lngState) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [latState === "set" || latState === "null" ? "lng" : "lat"],
      message: "lat and lng must be sent together",
    });
  }
}

// =============================================================================
export const CreateProjectInput = z
  .object({
    title: Title,
    // Round 4 set 3: optional — send typeKey (an admin-managed project type,
    // GET /v1/taxonomy/project-types). Set-2 builds keep sending `type`,
    // stored as LEGACY_PROJECT_TYPE_MAP[type]. One of the two is required.
    type: z.enum(ProjectTypeValues).optional(),
    typeKey: ProjectTypeKeyField.optional(),
    description: Description,
    // Production round 2 (decision 6): optional until submit — the wizard
    // asks for the location on its second step. Still taxonomy-checked when
    // sent (refineCity); submit refuses a project missing either
    // (PROJECT_LOCATION_REQUIRED).
    city: City.optional(),
    governorate: Governorate.optional(),
    addressLine: AddressLine.optional(),
    // Omitted = RANGE. Plain optionals (no .default) so the zod-v4 mobile
    // mirror stays identical — see the note on UpdateRoleInput.
    shootMode: z.enum(ShootModeValues).optional(),
    shootDays: ShootDays.optional(),
    shootStart: z.string().datetime().optional(),
    shootEnd: z.string().datetime().optional(),
    // ON-SET Phase 7 — applications close at the end of this Cairo day.
    // Production round 4 (G): optional on a draft, required at submit
    // (PROJECT_APPLY_DEADLINE_REQUIRED); the day rules (_PAST, _AFTER_SHOOT)
    // are checked by the service, not this schema.
    applyDeadline: z.string().datetime().optional(),
    lat: Latitude.optional(),
    lng: Longitude.optional(),
  })
  .superRefine(refineProjectTypeRequired)
  .superRefine(refineShootMode)
  .superRefine(refineLatLngPair)
  .superRefine(refineCity)
  .transform((d) => deriveShootWindow(d))
  .refine(
    (d) =>
      d.shootStart === undefined ||
      d.shootEnd === undefined ||
      new Date(d.shootEnd).getTime() >= new Date(d.shootStart).getTime(),
    { path: ["shootEnd"], message: "shootEnd must be on or after shootStart" },
  )
  .superRefine(refineScheduleNotPast);
export type CreateProjectInput = z.infer<typeof CreateProjectInput>;

// =============================================================================
// UpdateProjectInput — partial edits while DRAFT (or REJECTED → bumps to
// DRAFT atomically). All fields optional; shootEnd >= shootStart constraint
// applies when both are present in the same patch.
// city/governorate are deliberately NOT nullable: a location can be set or
// moved, never cleared, so a project that passed submit keeps one for good.
// =============================================================================
export const UpdateProjectInput = z
  .object({
    title: Title.optional(),
    // Round 4 set 3: typeKey must exist and not be archived when it changes.
    // A legacy `type` equal to the current key's legacyType is a no-op (it
    // never overwrites a finer key); a different one sets
    // LEGACY_PROJECT_TYPE_MAP[type]. Both sent → typeKey wins.
    type: z.enum(ProjectTypeValues).optional(),
    typeKey: ProjectTypeKeyField.optional(),
    description: Description.optional(),
    city: City.optional(),
    governorate: Governorate.optional(),
    addressLine: AddressLine.nullable().optional(),
    // The key from POST /projects/:id/cover-url. Null clears the cover.
    coverKey: z.string().trim().min(1).max(300).nullable().optional(),
    // shootMode and shootDays travel together. Switching to RANGE clears the
    // stored days; DAYS derives shootStart/shootEnd (see deriveShootWindow).
    shootMode: z.enum(ShootModeValues).optional(),
    shootDays: ShootDays.optional(),
    shootStart: z.string().datetime().nullable().optional(),
    shootEnd: z.string().datetime().nullable().optional(),
    // Round 4 (G): null clears it on a draft; a live project refuses that
    // (PROJECT_APPLY_DEADLINE_REQUIRED). Day rules run in the service.
    applyDeadline: z.string().datetime().nullable().optional(),
    // Null clears the pin; lat and lng move together.
    lat: Latitude.nullable().optional(),
    lng: Longitude.nullable().optional(),
  })
  .superRefine(refineShootMode)
  .superRefine(refineLatLngPair)
  .superRefine(refineCity)
  .transform((d) => deriveShootWindow(d))
  .refine(
    (d) => {
      const hasStart = d.shootStart !== undefined && d.shootStart !== null;
      const hasEnd = d.shootEnd !== undefined && d.shootEnd !== null;
      if (!hasStart || !hasEnd) return true;
      return (
        new Date(d.shootEnd as string).getTime() >=
        new Date(d.shootStart as string).getTime()
      );
    },
    { path: ["shootEnd"], message: "shootEnd must be on or after shootStart" },
  )
  .superRefine(refineScheduleNotPast);
export type UpdateProjectInput = z.infer<typeof UpdateProjectInput>;

// =============================================================================
// ReopenApplicationsInput (ON-SET Phase 7) — bring back roles the deadline
// cron auto-closed.
// -----------------------------------------------------------------------------
// A new deadline is REQUIRED, not optional. Reopening without moving the
// date forward hands the roles straight back to the cron, which closes them
// again within the hour — a "fixed it" that silently un-fixes itself is
// worse than a rejection.
// =============================================================================
export const ReopenApplicationsInput = z.object({
  applyDeadline: z.string().datetime(),
});
export type ReopenApplicationsInput = z.infer<typeof ReopenApplicationsInput>;

// UX phase B5: `POST /v1/projects/:id/submit` took no body; it now takes the
// publish screen's tick, stored with the submit. No body is still accepted.
export const SubmitProjectInput = z
  .object({
    consents: actionConsentsInput("PROJECT_SUBMIT").optional(),
  })
  .default({});
export type SubmitProjectInput = z.infer<typeof SubmitProjectInput>;

// =============================================================================
// ListMyProjectsQuery — producer-side scoped list. Status filter optional;
// when omitted, returns every status.
// =============================================================================
export const ListMyProjectsQuery = z.object({
  status: z.enum(ProjectStatusValues).optional(),
});
export type ListMyProjectsQuery = z.infer<typeof ListMyProjectsQuery>;

// =============================================================================
// ListProjectsAdminQuery — admin queue. Defaults to PENDING_REVIEW client-side.
// =============================================================================
export const ListProjectsAdminQuery = z.object({
  status: z.enum(ProjectStatusValues).optional(),
});
export type ListProjectsAdminQuery = z.infer<typeof ListProjectsAdminQuery>;

// =============================================================================
// RejectProjectInput — admin must supply a reason so the producer knows
// what to fix.
// =============================================================================
export const RejectProjectInput = z.object({
  reason: z.string().trim().min(2).max(500),
});
export type RejectProjectInput = z.infer<typeof RejectProjectInput>;

// QA 2026-11-02: a seeded "ADULT" role for ages 14–17 was publishable.
// Decision 2026-11-02: ON-SET has no minor roles at all, so every role
// targets 18+ whatever its (legacy) ageGroup says. Exported for the
// merged-state re-check and the apply-time guard.
export const ADULT_MIN_AGE = 18;

export function isAdultAgeRangeValid(d: {
  ageMin?: number | null;
  ageMax?: number | null;
}): boolean {
  const below = (n: number | null | undefined): boolean =>
    n !== null && n !== undefined && n < ADULT_MIN_AGE;
  return !below(d.ageMin) && !below(d.ageMax);
}

export const ROLE_AGE_BELOW_ADULT_MESSAGE = `A role must target ages ${ADULT_MIN_AGE} and over`;

/**
 * UX phase B7: the issue a role body's schema reports for ROLE_AGE_BELOW_ADULT
 * (refineAdultAge below), for the answers that check the ages outside the
 * schema (a patch with the switch on) to carry the same `params.issues`.
 */
export function roleAgeBelowAdultIssue(): z.ZodIssue {
  return {
    code: z.ZodIssueCode.custom,
    path: ["ageMin"],
    message: ROLE_AGE_BELOW_ADULT_MESSAGE,
    params: { [ISSUE_APP_CODE_PARAM]: ErrorCodes.ROLE_AGE_BELOW_ADULT },
  };
}

function refineAdultAge(
  d: {
    ageMin?: number | null;
    ageMax?: number | null;
  },
  ctx: z.RefinementCtx,
): void {
  if (!isAdultAgeRangeValid(d)) {
    addCodedIssue(
      ctx,
      ["ageMin"],
      ErrorCodes.ROLE_AGE_BELOW_ADULT,
      ROLE_AGE_BELOW_ADULT_MESSAGE,
    );
  }
}

// Production round 2 (decision 14): a role may ask for a height and/or weight
// range. The bounds are the talent's own (CreateTalentProfileInput heightCm /
// weightKg), so any talent value can be compared with any role range. Each
// side is optional; min <= max only when both are set.
export const ROLE_HEIGHT_CM_MIN = 100;
export const ROLE_HEIGHT_CM_MAX = 230;
export const ROLE_WEIGHT_KG_MIN = 30;
export const ROLE_WEIGHT_KG_MAX = 200;

const RoleHeightCm = z
  .number()
  .int()
  .min(ROLE_HEIGHT_CM_MIN)
  .max(ROLE_HEIGHT_CM_MAX);
const RoleWeightKg = z
  .number()
  .int()
  .min(ROLE_WEIGHT_KG_MIN)
  .max(ROLE_WEIGHT_KG_MAX);

/** The range pairs a role carries, and the field an inverted pair is reported on. */
const ROLE_RANGE_PAIRS = [
  ["ageMin", "ageMax"],
  ["heightMinCm", "heightMaxCm"],
  ["weightMinKg", "weightMaxKg"],
] as const;

type RoleRangeFields = Partial<
  Record<(typeof ROLE_RANGE_PAIRS)[number][number], number | null>
>;

/** min <= max for every pair whose two sides are both set in this body. */
function refineRoleRanges(d: RoleRangeFields, ctx: z.RefinementCtx): void {
  for (const [minKey, maxKey] of ROLE_RANGE_PAIRS) {
    const min = d[minKey];
    const max = d[maxKey];
    if (min === undefined || min === null) continue;
    if (max === undefined || max === null) continue;
    if (min > max) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [maxKey],
        message: `${maxKey} must be on or after ${minKey}`,
      });
    }
  }
}

// =============================================================================
// UX phase B3a — a role's look and level criteria, each optional; null (or
// absent on create) = any. Level criteria take a current rung of their scale
// and mean "at least" (./skill-level-criteria.ts).
// =============================================================================
/** UX phase B3a: the criteria as response keys (optional, nullable). */
export function RoleCriteriaViewFields() {
  return {
    eyeColor: z.enum(EyeColorValues).nullable().optional(),
    hairColor: z.enum(HairColorValues).nullable().optional(),
    build: z.enum(BodyBuildValues).nullable().optional(),
    clothingSize: z.enum(ClothingSizeValues).nullable().optional(),
    languageLevel: z.string().nullable().optional(),
    experienceLevel: z.string().nullable().optional(),
    professionalLevel: z.string().nullable().optional(),
    licenceLevel: z.string().nullable().optional(),
    stuntLevel: z.string().nullable().optional(),
    accentLevel: z.string().nullable().optional(),
  } as const;
}

const RoleCriteriaFields = {
  eyeColor: z.enum(EyeColorValues).nullish(),
  hairColor: z.enum(HairColorValues).nullish(),
  build: z.enum(BodyBuildValues).nullish(),
  clothingSize: z.enum(ClothingSizeValues).nullish(),
  languageLevel: SkillLevelCriteriaFields.languageLevel.nullish(),
  experienceLevel: SkillLevelCriteriaFields.experienceLevel.nullish(),
  professionalLevel: SkillLevelCriteriaFields.professionalLevel.nullish(),
  licenceLevel: SkillLevelCriteriaFields.licenceLevel.nullish(),
  stuntLevel: SkillLevelCriteriaFields.stuntLevel.nullish(),
  accentLevel: SkillLevelCriteriaFields.accentLevel.nullish(),
} as const;

// =============================================================================
// AddRoleInput — nested-create body. Used at POST /projects/:id/roles.
// =============================================================================
export const AddRoleInput = z
  .object({
    title: Title,
    headcount: z.number().int().positive().max(99).default(1),
    // Production round 1 (decision 4): required, men or women only.
    gender: z.enum(RoleGenderValues),
    ageMin: z.number().int().min(0).max(120).optional(),
    ageMax: z.number().int().min(0).max(120).optional(),
    // Decision 14 — optional look ranges, each side open.
    heightMinCm: RoleHeightCm.optional(),
    heightMaxCm: RoleHeightCm.optional(),
    weightMinKg: RoleWeightKg.optional(),
    weightMaxKg: RoleWeightKg.optional(),
    // UX phase B3a.
    ...RoleCriteriaFields,
    // Accepts legacy values from shipped clients; stored canonical.
    category: TalentCategoryField,
    requiredSkills: z
      .array(z.string().trim().min(1).max(60))
      .max(20)
      .default([]),
    // ON-SET Phase 9 — the softer half of the ask. Neither list blocks an
    // application; both rank. See shared/matching/skill-hits.ts.
    preferredSkills: z
      .array(z.string().trim().min(1).max(60))
      .max(20)
      .default([]),
    // KID is rejected at the boundary: ON-SET has no minor roles (decision
    // 2026-11-02). The enum value stays in the DB for legacy rows only.
    ageGroup: z.literal("ADULT").optional(),
    dialects: z.array(z.enum(DialectValues)).max(5).default([]),
    // Production round 1 (decision 6): PAID or UNPAID only on write.
    payStatus: z.enum(RolePayStatusValues),
    // Optional even when PAID — "paid, rate to be agreed" is a real answer.
    payAmountEgp: z.number().int().nonnegative().max(10_000_000).optional(),
    description: Description,
  })
  // ageMin/ageMax, heightMinCm/heightMaxCm, weightMinKg/weightMaxKg.
  .superRefine(refineRoleRanges)
  .refine(
    (d) => !d.requiredSkills.some((skill) => d.preferredSkills.includes(skill)),
    {
      path: ["preferredSkills"],
      // A skill in both lists is a producer contradicting themselves, and it
      // would double-count in the ranking.
      message: "A skill cannot be both required and preferred",
    },
  )
  .refine((d) => d.payStatus === "PAID" || d.payAmountEgp === undefined, {
    path: ["payAmountEgp"],
    message: "payAmountEgp only applies when payStatus is PAID",
  })
  .superRefine(refineAdultAge);
export type AddRoleInput = z.infer<typeof AddRoleInput>;

// UpdateRoleInput is `AddRoleInput.partial()` minus the cross-field refinements
// (Zod can't apply refines to partial schemas without re-stating them). We
// re-state the key refines so updates can't smuggle invalid combinations
// within a single patch. Cross-state checks (patch vs DB) live in the
// service layer — see ProjectService.updateRole.
export const UpdateRoleInput = z
  .object({
    title: Title.optional(),
    headcount: z.number().int().positive().max(99).optional(),
    // Production round 1: a role always has a gender now — no null.
    gender: z.enum(RoleGenderValues).optional(),
    ageMin: z.number().int().min(0).max(120).nullable().optional(),
    ageMax: z.number().int().min(0).max(120).nullable().optional(),
    // Decision 14 — null clears a side.
    heightMinCm: RoleHeightCm.nullable().optional(),
    heightMaxCm: RoleHeightCm.nullable().optional(),
    weightMinKg: RoleWeightKg.nullable().optional(),
    weightMaxKg: RoleWeightKg.nullable().optional(),
    // UX phase B3a.
    ...RoleCriteriaFields,
    category: TalentCategoryField.optional(),
    requiredSkills: z
      .array(z.string().trim().min(1).max(60))
      .max(20)
      .optional(),
    preferredSkills: z
      .array(z.string().trim().min(1).max(60))
      .max(20)
      .optional(),
    ageGroup: z.literal("ADULT").nullable().optional(),
    dialects: z.array(z.enum(DialectValues)).max(5).optional(),
    payStatus: z.enum(RolePayStatusValues).optional(),
    payAmountEgp: z
      .number()
      .int()
      .nonnegative()
      .max(10_000_000)
      .nullable()
      .optional(),
    description: Description.optional(),
  })
  // Within-patch range consistency (age, height, weight). A patch carrying
  // one side is checked against the stored row in ProjectService.updateRole.
  .superRefine(refineRoleRanges)
  // Within-patch skill-list consistency. A patch carrying only one of the two
  // lists is checked against the stored row in ProjectService.updateRole —
  // the same split the pay fields use.
  .refine(
    (d) => {
      if (d.requiredSkills === undefined || d.preferredSkills === undefined)
        return true;
      return !d.requiredSkills.some((skill) =>
        d.preferredSkills!.includes(skill),
      );
    },
    {
      path: ["preferredSkills"],
      message: "A skill cannot be both required and preferred",
    },
  )
  // Within-patch payStatus/payAmountEgp consistency. Both checks fire only
  // when the relevant fields appear in the SAME patch — drift between patch
  // and DB state is reconciled in ProjectService.updateRole.
  .refine(
    (d) => {
      // If the patch flips payStatus to non-PAID, payAmountEgp in the same
      // patch must be cleared (null) or omitted. Setting a positive amount
      // alongside a non-PAID status is contradictory.
      if (d.payStatus !== undefined && d.payStatus !== "PAID") {
        return d.payAmountEgp === undefined || d.payAmountEgp === null;
      }
      return true;
    },
    {
      path: ["payAmountEgp"],
      message: "payAmountEgp must be cleared when payStatus is not PAID",
    },
  )
  .superRefine(refineAdultAge);
export type UpdateRoleInput = z.infer<typeof UpdateRoleInput>;

// =============================================================================
// RoleView — what producer + (later) talent see for one role.
// =============================================================================
export const RoleView = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  headcount: z.number().int(),
  gender: z.enum(GenderValues).nullable(),
  ageMin: z.number().int().nullable(),
  ageMax: z.number().int().nullable(),
  // Production round 2 (decision 14) — null = that side is open.
  heightMinCm: z.number().int().nullable(),
  heightMaxCm: z.number().int().nullable(),
  weightMinKg: z.number().int().nullable(),
  weightMaxKg: z.number().int().nullable(),
  // UX phase B3a: look and level criteria, null = any. Optional so a client
  // parsing an older server still works.
  ...RoleCriteriaViewFields(),
  // Deprecated scalar (= categories[0]) kept for shipped clients.
  category: z.enum(TalentCategoryValues),
  // ON-SET Phase 2: multi-category targeting — always canonical.
  categories: z.array(z.enum(TalentCategoryValues)),
  requiredSkills: z.array(z.string()),
  // ON-SET Phase 9 — ranks below requiredSkills. Neither blocks an apply.
  preferredSkills: z.array(z.string()),
  // ON-SET Phase 9 — null on every role written before the composer, and on
  // any role whose producer did not say. Only ADULT is writable until the
  // kid-account work lands.
  ageGroup: z.enum(RoleAgeGroupValues).nullable(),
  dialects: z.array(z.enum(DialectValues)),
  payStatus: z.enum(PayStatusValues),
  payAmountEgp: z.number().int().nullable(),
  description: z.string(),
  closedAt: z.string().datetime().nullable(),
  // ON-SET Phase 7 — set by the deadline cron alongside closedAt, and by
  // nothing else. It is the marker that says "reopen may touch this row";
  // a role a producer closed deliberately has closedAt but never this.
  autoClosedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type RoleView = z.infer<typeof RoleView>;

// =============================================================================
// ProjectView — composite view used everywhere a project is read.
// `roles` is included by default — producer dashboard and admin queue both
// need it; talent feed (Phase 3) will read individual roles via /v1/roles.
// =============================================================================
export const ProjectView = z.object({
  id: z.string(),
  producerId: z.string(),
  title: z.string(),
  // Deprecated scalar kept for set-2 builds: always the typeKey's legacyType.
  type: z.enum(ProjectTypeValues),
  // Round 4 set 3: the admin-managed project type's permanent key.
  typeKey: z.string(),
  description: z.string(),
  // Production round 2 (decision 6): null on a draft that has not picked its
  // location yet. Owner/admin view only — every talent-facing project read
  // stays non-null, because only projects that passed submit reach them.
  city: z.string().nullable(),
  governorate: z.string().nullable(),
  // ON-SET Phase 8. ProjectView is served to the owning producer and to
  // admins only — both already know where their own shoot is — so it is
  // unconditional HERE. The reveal rule governs the talent-facing views.
  addressLine: z.string().nullable(),
  // ON-SET Phase 9 — public once the project is. Null on every project that
  // never got one, which is all of them before this phase.
  coverUrl: z.string().url().nullable(),
  shootStart: z.string().datetime().nullable(),
  shootEnd: z.string().datetime().nullable(),
  // Production round 1. DAYS: the shoot is exactly shootDays, and
  // shootStart/shootEnd are its first/last day. RANGE: shootDays is [].
  shootMode: z.enum(ShootModeValues),
  shootDays: z.array(z.string()),
  // ON-SET Phase 7 — applications close at the end of this Cairo day.
  // Null on a draft that has not set one, and on live projects published
  // before round 4 made it required (they keep running without a timer).
  applyDeadline: z.string().datetime().nullable(),
  // Production round 1 — the map pin. Owner/admin view, so unconditional
  // here, exactly like addressLine.
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  status: z.enum(ProjectStatusValues),
  rolesFrozen: z.boolean(),
  // Owner rule 2026-12-17: may the producer add a role right now? True iff
  // the status takes roles (PUBLISHED, or DRAFT with rolesFrozen false) AND
  // applyDeadline has not passed — the same Cairo-day rule as applications:
  // open through the whole deadline day, passed from the first instant of
  // the next Cairo day. A null deadline never passes. Computed when the view
  // is built. The app hides the add-role button when false, and still
  // handles 409 PROJECT_ROLE_DEADLINE_PASSED from POST /projects/:id/roles,
  // which a screen left open across midnight will meet.
  canAddRoles: z.boolean(),
  moderatedAt: z.string().datetime().nullable(),
  moderatedBy: z.string().nullable(),
  // ON-SET Phase 9 — when the producer wrapped this. Null on every status
  // except CLOSED, and null on CLOSED rows that predate the column.
  closedAt: z.string().datetime().nullable(),
  // QA 2026-11-02: when the project first went live. Non-null means it can
  // never be deleted — the client offers Close instead of Delete.
  firstPublishedAt: z.string().datetime().nullable(),
  // Reviewer-supplied reason on REJECTED. Mirrors the verification pattern.
  rejectionReason: z.string().nullable(),
  // QA 2026-11-02: an admin hid this project (reversible). Talent cannot
  // see it; the owner sees it marked hidden, with the reason.
  hiddenAt: z.string().datetime().nullable(),
  hiddenReason: z.string().nullable(),
  // UX phase B3b: when the producer archived this published project back to
  // drafts (POST /projects/:id/archive). Non-null only while it is an
  // archived DRAFT; submit and close clear it.
  archivedAt: z.string().datetime().nullable().optional(),
  roles: z.array(RoleView),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  // UX phase B6: on the producer's list, single read and invite accept, what
  // the reader holds on this project (OWNER, or their team permission) and
  // the project's company name. Absent on every other project response.
  myPermission: z.enum(ProjectPermissionValues).optional(),
  ownerName: z.string().optional(),
});
export type ProjectView = z.infer<typeof ProjectView>;

// =============================================================================
// ProjectStats (ON-SET Phase 9) — the producer dashboard's numbers.
// -----------------------------------------------------------------------------
// One shape serving two surfaces: the counts on the project cards in the
// projects tab, and the tiles + per-role rows on a project's dashboard. They
// are the same numbers, so they come from the same aggregate — a card that
// says "12 applied" opening onto a dashboard that says 11 is the failure
// this consolidation exists to prevent.
// =============================================================================

/**
 * The applicant funnel, partitioned. Every live or dead application sits in
 * exactly one of these, so they sum to the total ever received and can be
 * added across roles without double-counting.
 *
 * The four map one-to-one onto the producer's applicant folders:
 * to_review / shortlist / booked / no.
 */
export const FunnelCounts = z.object({
  submitted: z.number().int(),
  shortlisted: z.number().int(),
  booked: z.number().int(),
  /** The "No" folder — producer-rejected plus talent-withdrawn. */
  rejected: z.number().int(),
});
export type FunnelCounts = z.infer<typeof FunnelCounts>;

export const RoleStats = FunnelCounts.extend({
  roleId: z.string(),
  title: z.string(),
  /**
   * Live applications the producer has never acknowledged.
   *
   * Counts unseen, not "arrived recently": a producer who has not opened the
   * role sees every applicant as new, which is true. Cleared by the explicit
   * mark-seen call, never by a GET.
   */
  newCount: z.number().int(),
  /**
   * @deprecated Self-tape removed (simplification); always 0; field removed
   * next release. Builds already on phones still read it.
   */
  withTape: z.literal(0),
});
export type RoleStats = z.infer<typeof RoleStats>;

export const ProjectStats = FunnelCounts.extend({
  projectId: z.string(),
  /** Sum of every role's newCount — what the project card badges. */
  newCount: z.number().int(),
  // Roles carrying no applications are still listed, with zeroes. An absent
  // row would read on the dashboard as a role that does not exist.
  roles: z.array(RoleStats),
});
export type ProjectStats = z.infer<typeof ProjectStats>;

// =============================================================================
// MarkApplicationsSeenInput — clears "N new".
//
// Its own POST rather than a side effect of reading the list: a GET that
// writes cannot be retried, prefetched or cached, and the client is the only
// thing that knows whether the applicants were actually put on screen.
// =============================================================================
export const MarkApplicationsSeenInput = z.object({
  // Scope to one role, or omit for every role on the project.
  roleId: z.string().trim().min(1).optional(),
});
export type MarkApplicationsSeenInput = z.infer<
  typeof MarkApplicationsSeenInput
>;

export const MarkApplicationsSeenResult = z.object({
  /** How many rows this call actually stamped. Zero on a repeat — it is idempotent. */
  marked: z.number().int(),
});
export type MarkApplicationsSeenResult = z.infer<
  typeof MarkApplicationsSeenResult
>;
