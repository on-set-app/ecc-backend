import { Prisma } from "@prisma/client";

import {
  matchingCategories,
  talentGendersFound,
  type BodyBuild,
  type ClothingSize,
  type Dialect,
  type EyeColor,
  type HairColor,
  type ProfileTab,
  type StoredGender,
  type TalentCategory,
  type TalentCountFilter,
  type TalentSearchLanguage,
  type TalentSearchMissing,
} from "@shared";

import { escapeLikePattern } from "../../../infra/prisma/like-pattern";
import type { MinorViewer } from "../../guardian/minor-reach";
import { foldArabic, foldArabicSql } from "../../messaging/arabic-fold";
import { adultCutoff } from "../../project/minor-roles-cleanup";
import { listedVisibilities } from "../helpers/visibility";

// =============================================================================
// Talent search phase: the producer talent search as SQL.
// -----------------------------------------------------------------------------
// The search (TalentRepository.searchPage) and the live count
// (TalentRepository.countMatches, countWithout) read the same conditions,
// built here. One
// SQL query does what Prisma's query builder cannot: fold Arabic spelling
// variants in the name search (the trigram indexes are on the folded names),
// order by computed tiers (exact before maybe, ready before not)
// and count in one round trip.
//
// Every condition is one of:
//   * a rule: who this producer may find at all (not deleted or hidden,
//     listed for them, no block, the minor rule) and the name search. Never
//     dropped, never a "maybe".
//   * a filter: what the producer asked for. A count may suggest dropping it
//     (TalentCountFilter). Four can be blank (height, build, hair color, the
//     date of someone LIMITED with none): with includeMaybe, a profile that
//     passes everything else but is blank there is a "maybe".
//
// The age rule is the one the Prisma search had (B3 and the hidden-age fix),
// condition for condition (ageRangeSql): an adult who hides their age and
// gave no playing age is never found by an age search, as an exact match or
// a maybe.
// =============================================================================

/** What a producer's search looks for, and who is looking. */
export interface TalentSearchCriteria {
  // --- who is searching -------------------------------------------------
  readonly requestingProducerId: string;
  /** Verified right now (helpers/visibility.ts). */
  readonly producerVerified: boolean;
  /** The minor rule for this producer (minor-reach.ts). */
  readonly minors: MinorViewer;
  // --- rules ------------------------------------------------------------
  /** Name search, display or stage name; never dropped. */
  readonly nameQuery?: string;
  // --- filters ----------------------------------------------------------
  readonly categories?: readonly TalentCategory[];
  readonly gender?: StoredGender;
  readonly governorates?: readonly string[];
  readonly ageRange?: { readonly min?: number; readonly max?: number };
  readonly skills?: readonly string[];
  readonly languages?: readonly TalentSearchLanguage[];
  readonly dialects?: readonly Dialect[];
  readonly height?: { readonly min?: number; readonly max?: number };
  readonly builds?: readonly BodyBuild[];
  readonly hairColors?: readonly HairColor[];
  /** A Cairo calendar day, YYYY-MM-DD, today or later. */
  readonly freeFrom?: string;
  readonly hasReel?: boolean;
  // Filters the app no longer sends (the Later list). Never suggested.
  readonly openToTravel?: boolean;
  readonly eyeColor?: EyeColor;
  readonly clothingSize?: ClothingSize;
  /** One entry per level filter: the stored levels that meet it. */
  readonly skillLevels?: readonly (readonly string[])[];
}

/** One condition of a search. */
export interface SearchCondition {
  /** The filter it belongs to; null for a rule or a Later-list filter. */
  readonly filter: TalentCountFilter | null;
  /** The value it stands for, when the filter drops one value at a time. */
  readonly value?: string;
  /** The profile matches. */
  readonly match: Prisma.Sql;
  /** Can be blank: the profile is blank here (a "maybe"), and which detail. */
  readonly blank?: {
    readonly sql: Prisma.Sql;
    readonly missing: TalentSearchMissing;
  };
}

/** The language filter's two-letter codes (old profile rows carry them). */
const LANGUAGE_CODES: Readonly<Record<TalentSearchLanguage, string>> = {
  Arabic: "ar",
  English: "en",
  French: "fr",
  German: "de",
  Italian: "it",
  Spanish: "es",
  Turkish: "tr",
  Russian: "ru",
  Chinese: "zh",
};

/**
 * `date` as the timestamp(3) Prisma stores (UTC, no time zone), whatever the
 * session's time zone is.
 */
function utcTimestamp(date: Date): Prisma.Sql {
  return Prisma.sql`(CAST(${date.toISOString()} AS timestamptz) AT TIME ZONE 'UTC')`;
}

/** A list parameter as a Postgres array of `type` (a quoted enum name or text). */
function list(values: readonly string[], type: string): Prisma.Sql {
  return Prisma.sql`CAST(${[...values]} AS ${Prisma.raw(type)}[])`;
}

function and(parts: readonly Prisma.Sql[]): Prisma.Sql {
  return parts.length === 0
    ? Prisma.sql`TRUE`
    : Prisma.sql`(${Prisma.join(parts, " AND ")})`;
}

function or(parts: readonly Prisma.Sql[]): Prisma.Sql {
  return parts.length === 0
    ? Prisma.sql`FALSE`
    : Prisma.sql`(${Prisma.join(parts, " OR ")})`;
}

/** minorReachableWhere (minor-reach.ts) as SQL, branch for branch. */
function minorReachableSql(viewer: MinorViewer): Prisma.Sql {
  if (!viewer.switchOn) {
    return Prisma.sql`(t."isMinor" = false OR (t."guardianConsentStatus" = 'APPROVED' AND t."guardianSetupAt" IS NULL))`;
  }
  if (!viewer.verifiedProducer) return Prisma.sql`t."isMinor" = false`;
  return Prisma.sql`(t."isMinor" = false OR (t."guardianConsentStatus" = 'APPROVED' AND t."guardianSetupAt" IS NOT NULL))`;
}

/**
 * The age filter (B3, and the hidden-age privacy fix). An age search sorts
 * talents into four groups:
 *   1. an adult with a playing age: the playing range overlaps the asked
 *      range, whatever hideAge says;
 *   2. a minor (by the flag or the dob): on dob, whatever hideAge says;
 *   3. an adult with no playing age who shows their age: on dob;
 *   4. an adult with no playing age who hides it: never found.
 * The dob bounds are the local calendar date of `now`, `max + 1` years back
 * for the older bound, as the service has always computed them.
 */
export function ageRangeSql(
  range: { readonly min?: number; readonly max?: number },
  now: Date,
): Prisma.Sql | null {
  const { min, max } = range;
  if (min === undefined && max === undefined) return null;
  const dobMin =
    max !== undefined
      ? new Date(now.getFullYear() - max - 1, now.getMonth(), now.getDate())
      : undefined;
  const dobMax =
    min !== undefined
      ? new Date(now.getFullYear() - min, now.getMonth(), now.getDate())
      : undefined;
  const cutoff = adultCutoff(now);
  const playing = and([
    Prisma.sql`t."isMinor" = false`,
    Prisma.sql`t."dob" <= ${utcTimestamp(cutoff)}`,
    Prisma.sql`t."playingAgeMin" IS NOT NULL`,
    Prisma.sql`t."playingAgeMax" IS NOT NULL`,
    ...(max !== undefined ? [Prisma.sql`t."playingAgeMin" <= ${max}`] : []),
    ...(min !== undefined ? [Prisma.sql`t."playingAgeMax" >= ${min}`] : []),
  ]);
  const byDob = and([
    or([
      Prisma.sql`t."isMinor" = true`,
      Prisma.sql`t."dob" > ${utcTimestamp(cutoff)}`,
      Prisma.sql`(t."hideAge" = false AND (t."playingAgeMin" IS NULL OR t."playingAgeMax" IS NULL))`,
    ]),
    ...(dobMin ? [Prisma.sql`t."dob" >= ${utcTimestamp(dobMin)}`] : []),
    ...(dobMax ? [Prisma.sql`t."dob" <= ${utcTimestamp(dobMax)}`] : []),
  ]);
  return or([playing, byDob]);
}

/**
 * The free-from filter on the stored availability, read the way
 * effectiveAvailability (talent.mapper.ts) reads it: OPEN; BUSY until
 * before the day (with no end it reads OPEN there, though the database keeps
 * busyUntil set while BUSY); LIMITED or NOT_AVAILABLE with a
 * date on or before the day (a date already come reads OPEN, and the day is
 * today or later). NOT_LOOKING and NOT_AVAILABLE with no date never match;
 * LIMITED with no date is the blank side.
 */
function freeFromSql(day: string): SearchCondition {
  const date = Prisma.sql`CAST(${day} AS date)`;
  return {
    filter: "freeFrom",
    match: or([
      Prisma.sql`t."availabilityStatus" = 'OPEN'`,
      Prisma.sql`(t."availabilityStatus" = 'BUSY' AND (t."busyUntil" IS NULL OR t."busyUntil" < ${date}))`,
      Prisma.sql`(t."availabilityStatus" IN ('LIMITED', 'NOT_AVAILABLE') AND t."availableFrom" <= ${date})`,
    ]),
    blank: {
      sql: Prisma.sql`(t."availabilityStatus" = 'LIMITED' AND t."availableFrom" IS NULL)`,
      missing: "FREE_FROM",
    },
  };
}

/**
 * A language: on the profile's languages list (the name in any case, or its
 * code), or a pick of that language's skill: a skill of a LANG section (the
 * skills list's foreign languages) whose English label is the name.
 */
function languageSql(language: TalentSearchLanguage): Prisma.Sql {
  const code = LANGUAGE_CODES[language];
  const spellings = [
    ...new Set([
      language,
      language.toLowerCase(),
      language.toUpperCase(),
      code,
      code.toUpperCase(),
    ]),
  ];
  return Prisma.sql`(t."languages" && ${list(spellings, "text")} OR t."skills" && COALESCE((SELECT array_agg(s."value") FROM "Skill" s JOIN "SkillSection" ss ON ss."id" = s."sectionId" WHERE ss."levels" = 'LANG' AND lower(s."labelEn") = ${language.toLowerCase()}), ARRAY[]::text[]))`;
}

/** Every condition of a search, rules first, filters in TalentCountFilter order. */
export function searchConditions(
  criteria: TalentSearchCriteria,
  now: Date = new Date(),
): SearchCondition[] {
  const out: SearchCondition[] = [];
  const rule = (match: Prisma.Sql) => out.push({ filter: null, match });

  // --- rules ------------------------------------------------------------
  rule(Prisma.sql`t."deletedAt" IS NULL`);
  // QA 2026-11-02: a profile hidden by moderation is out of the directory.
  rule(Prisma.sql`t."hiddenAt" IS NULL`);
  // PUBLIC (UX phase B3a: plus VERIFIED_PRODUCERS for a verified producer).
  rule(
    Prisma.sql`t."visibility" = ANY(${list(listedVisibilities(criteria.producerVerified), '"ProfileVisibility"')})`,
  );
  // Reciprocal block: talent put this producer on their block list.
  rule(
    Prisma.sql`NOT (t."blockedProducers" @> ARRAY[${criteria.requestingProducerId}]::text[])`,
  );
  rule(minorReachableSql(criteria.minors));
  if (criteria.nameQuery) {
    const pattern = `%${escapeLikePattern(foldArabic(criteria.nameQuery))}%`;
    rule(
      Prisma.sql`(${foldArabicSql(Prisma.sql`t."displayName"`)} ILIKE ${pattern} OR ${foldArabicSql(Prisma.sql`t."stageName"`)} ILIKE ${pattern})`,
    );
  }
  // Later-list filters: kept, never suggested.
  const later = (match: Prisma.Sql) => out.push({ filter: null, match });
  if (criteria.openToTravel !== undefined) {
    later(Prisma.sql`t."openToTravel" = ${criteria.openToTravel}`);
  }
  if (criteria.eyeColor) {
    later(Prisma.sql`t."eyeColor" = CAST(${criteria.eyeColor} AS "EyeColor")`);
  }
  if (criteria.clothingSize) {
    later(
      Prisma.sql`t."clothingSize" = CAST(${criteria.clothingSize} AS "ClothingSize")`,
    );
  }
  for (const levels of criteria.skillLevels ?? []) {
    later(
      or(
        levels.map(
          (level) =>
            Prisma.sql`t."skillsDetailed" @> CAST(${JSON.stringify([{ level }])} AS jsonb)`,
        ),
      ),
    );
  }

  // --- filters ----------------------------------------------------------
  if (criteria.governorates?.length) {
    out.push({
      filter: "governorate",
      match: Prisma.sql`t."governorate" = ANY(${list(criteria.governorates, "text")})`,
    });
  }
  if (criteria.categories?.length) {
    // Round 4 set 3 (§1.2): MODEL finds every modeling kind, and a kind
    // also finds talents still on MODEL.
    out.push({
      filter: "category",
      match: Prisma.sql`t."categories" && ${list(matchingCategories(criteria.categories), '"TalentCategory"')}`,
    });
  }
  if (criteria.gender) {
    // UX phase B3a: either list (talentGendersFound).
    out.push({
      filter: "gender",
      match: Prisma.sql`t."gender" = ANY(${list(talentGendersFound(criteria.gender), '"Gender"')})`,
    });
  }
  const age = criteria.ageRange ? ageRangeSql(criteria.ageRange, now) : null;
  if (age) out.push({ filter: "age", match: age });
  for (const skill of criteria.skills ?? []) {
    out.push({
      filter: "skills",
      value: skill,
      match: Prisma.sql`t."skills" @> ARRAY[${skill}]::text[]`,
    });
  }
  for (const language of criteria.languages ?? []) {
    out.push({
      filter: "languages",
      value: language,
      match: languageSql(language),
    });
  }
  for (const dialect of criteria.dialects ?? []) {
    out.push({
      filter: "dialects",
      value: dialect,
      match: Prisma.sql`t."dialects" @> ${list([dialect], '"Dialect"')}`,
    });
  }
  const height = criteria.height ?? {};
  if (height.min !== undefined || height.max !== undefined) {
    out.push({
      filter: "height",
      match: and([
        Prisma.sql`t."heightCm" IS NOT NULL`,
        ...(height.min !== undefined
          ? [Prisma.sql`t."heightCm" >= ${height.min}`]
          : []),
        ...(height.max !== undefined
          ? [Prisma.sql`t."heightCm" <= ${height.max}`]
          : []),
      ]),
      blank: { sql: Prisma.sql`t."heightCm" IS NULL`, missing: "HEIGHT" },
    });
  }
  if (criteria.builds?.length) {
    out.push({
      filter: "build",
      match: Prisma.sql`t."build" = ANY(${list(criteria.builds, '"BodyBuild"')})`,
      blank: { sql: Prisma.sql`t."build" IS NULL`, missing: "BUILD" },
    });
  }
  if (criteria.hairColors?.length) {
    out.push({
      filter: "hairColor",
      match: Prisma.sql`t."hairColor" = ANY(${list(criteria.hairColors, '"HairColor"')})`,
      blank: { sql: Prisma.sql`t."hairColor" IS NULL`, missing: "HAIR_COLOR" },
    });
  }
  if (criteria.freeFrom) out.push(freeFromSql(criteria.freeFrom));
  if (criteria.hasReel) {
    // The rule of the reel on a search row (toSearchReel).
    out.push({
      filter: "hasReel",
      match: Prisma.sql`EXISTS (SELECT 1 FROM "MediaAsset" m WHERE m."talentId" = t."id" AND m."deletedAt" IS NULL AND m."isShowreel" = true AND m."kind" = 'VIDEO')`,
    });
  }
  return out;
}

/** Every condition matches: an exact match. */
export function exactSql(conditions: readonly SearchCondition[]): Prisma.Sql {
  return and(conditions.map((c) => c.match));
}

/** Every condition matches or, where it can, is blank: exact or maybe. */
export function looseSql(conditions: readonly SearchCondition[]): Prisma.Sql {
  return and(
    conditions.map((c) =>
      c.blank ? Prisma.sql`(${c.match} OR ${c.blank.sql})` : c.match,
    ),
  );
}

/** The blank-able conditions all match: tells an exact row from a maybe. */
export function exactOnBlankableSql(
  conditions: readonly SearchCondition[],
): Prisma.Sql {
  // A blank side reads NULL in some matches (build = ANY(…) on a NULL build);
  // COALESCE keeps NOT and CASE on this two-valued.
  return and(
    conditions
      .filter((c) => c.blank)
      .map((c) => Prisma.sql`COALESCE(${c.match}, false)`),
  );
}

/** The conditions a dropped filter (or one value of it) leaves. */
export function withoutSql(
  conditions: readonly SearchCondition[],
  dropped: { readonly filter: TalentCountFilter; readonly value?: string },
): Prisma.Sql {
  return exactSql(
    conditions.filter(
      (c) =>
        c.filter !== dropped.filter ||
        (dropped.value !== undefined && c.value !== dropped.value),
    ),
  );
}

/** The filters a zero count can suggest dropping, in TalentCountFilter order. */
export function droppableFilters(
  conditions: readonly SearchCondition[],
): { readonly filter: TalentCountFilter; readonly value?: string }[] {
  const out: { filter: TalentCountFilter; value?: string }[] = [];
  const seen = new Set<string>();
  for (const c of conditions) {
    if (c.filter === null) continue;
    const key = `${c.filter}\u0000${c.value ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(
      c.value === undefined
        ? { filter: c.filter }
        : { filter: c.filter, value: c.value },
    );
  }
  return out;
}

// -----------------------------------------------------------------------------
// Order
// -----------------------------------------------------------------------------

/** How a search page is ordered. */
export interface SearchOrder {
  /** DEFAULT: the order the search always had. */
  readonly sort: "DEFAULT" | "BEST_FIT" | "RECENT";
  /** Exact matches first, then maybes (includeMaybe). */
  readonly maybe: boolean;
  /**
   * Ready talent first: ready for any of these tabs, or for any tab at all
   * ("ANY"); null for no readiness tier.
   */
  readonly readyTabs: readonly ProfileTab[] | "ANY" | null;
}

/** One column of the order, and its value on a row. */
export interface OrderKey {
  readonly sql: Prisma.Sql;
  readonly direction: "ASC" | "DESC";
  readonly kind: "rank" | "int" | "time" | "id";
}

/** The ready tier as 0 (ready) or 1 (not). */
function readyRankSql(tabs: readonly ProfileTab[] | "ANY"): Prisma.Sql {
  const ready =
    tabs === "ANY"
      ? Prisma.sql`cardinality(t."readyTabs") > 0`
      : Prisma.sql`t."readyTabs" && ${list(tabs, '"ProfileTab"')}`;
  return Prisma.sql`(CASE WHEN ${ready} THEN 0 ELSE 1 END)`;
}

/** The order's columns, first to last; the last two are always lastActiveAt, id. */
export function orderKeys(
  order: SearchOrder,
  conditions: readonly SearchCondition[],
): OrderKey[] {
  const keys: OrderKey[] = [];
  if (order.maybe) {
    keys.push({
      sql: Prisma.sql`(CASE WHEN ${exactOnBlankableSql(conditions)} THEN 0 ELSE 1 END)`,
      direction: "ASC",
      kind: "rank",
    });
  }
  if (order.readyTabs !== null) {
    keys.push({
      sql: readyRankSql(order.readyTabs),
      direction: "ASC",
      kind: "rank",
    });
  }
  if (order.sort === "BEST_FIT") {
    keys.push({
      sql: Prisma.sql`t."completeness"`,
      direction: "DESC",
      kind: "int",
    });
  }
  keys.push({
    sql: Prisma.sql`t."lastActiveAt"`,
    direction: "DESC",
    kind: "time",
  });
  keys.push({ sql: Prisma.sql`t."id"`, direction: "DESC", kind: "id" });
  return keys;
}

/** A row's position in the order: one value per key. */
export type OrderPosition = readonly (number | string | Date)[];

function keyValue(key: OrderKey, value: number | string | Date): Prisma.Sql {
  if (key.kind === "time") return utcTimestamp(value as Date);
  return Prisma.sql`${value}`;
}

/** Rows strictly after `after` in this order (a keyset bound). */
export function afterSql(
  keys: readonly OrderKey[],
  after: OrderPosition,
): Prisma.Sql {
  const branches = keys.map((key, i) => {
    const equal = keys
      .slice(0, i)
      .map((k, j) => Prisma.sql`${k.sql} = ${keyValue(k, after[j])}`);
    const beyond =
      key.direction === "ASC"
        ? Prisma.sql`${key.sql} > ${keyValue(key, after[i])}`
        : Prisma.sql`${key.sql} < ${keyValue(key, after[i])}`;
    return and([...equal, beyond]);
  });
  return or(branches);
}

/** ORDER BY for these keys. */
export function orderBySql(keys: readonly OrderKey[]): Prisma.Sql {
  return Prisma.join(
    keys.map((k) => Prisma.sql`${k.sql} ${Prisma.raw(k.direction)}`),
    ", ",
  );
}
