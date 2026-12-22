import { Prisma } from "@prisma/client";

import { adultCutoff } from "../../project/minor-roles-cleanup";

import {
  ageRangeSql,
  afterSql,
  droppableFilters,
  exactOnBlankableSql,
  exactSql,
  looseSql,
  orderKeys,
  searchConditions,
  withoutSql,
  type TalentSearchCriteria,
} from "./search-sql";

// =============================================================================
// Talent search phase: the SQL the producer search is built from. The queries
// themselves run against Postgres in test/integration/talent-search-filters
// .spec.ts (and the earlier search suites); this pins what each part asks for:
// the parameters it binds and the clauses around them.
// =============================================================================

const NOW = new Date(2026, 11, 19, 15, 30);
const CUTOFF = adultCutoff(NOW);

const BASE: TalentSearchCriteria = {
  requestingProducerId: "p1",
  producerVerified: false,
  // UX phase B7: switch off, so minors follow today's rule.
  minors: { switchOn: false, verifiedProducer: false },
};

/** SQL text with each placeholder replaced by its bound value. */
function render(sql: Prisma.Sql): string {
  return sql.text.replace(/\$(\d+)/g, (_, n: string) => {
    const value = sql.values[Number(n) - 1];
    return JSON.stringify(value instanceof Date ? value.toISOString() : value);
  });
}

/** The pre-B3 service formula for a dob bound, kept here as the reference. */
function dobBound(years: number): string {
  return new Date(
    NOW.getFullYear() - years,
    NOW.getMonth(),
    NOW.getDate(),
  ).toISOString();
}

const rendered = (criteria: Partial<TalentSearchCriteria>) =>
  searchConditions({ ...BASE, ...criteria }, NOW).map((c) => ({
    filter: c.filter,
    value: c.value,
    sql: render(c.match),
    blank: c.blank && { sql: render(c.blank.sql), missing: c.blank.missing },
  }));

describe("searchConditions — rules", () => {
  it("lists PUBLIC talent for an unverified producer, VERIFIED_PRODUCERS too for a verified one", () => {
    const visibility = (producerVerified: boolean) =>
      rendered({ producerVerified }).find((c) => c.sql.includes("visibility"))
        ?.sql;
    expect(visibility(false)).toBe(
      `t."visibility" = ANY(CAST(["PUBLIC"] AS "ProfileVisibility"[]))`,
    );
    expect(visibility(true)).toBe(
      `t."visibility" = ANY(CAST(["PUBLIC","VERIFIED_PRODUCERS"] AS "ProfileVisibility"[]))`,
    );
  });

  it("keeps deleted, hidden and blocking profiles out, and the minor rule, with no filter", () => {
    expect(rendered({})).toEqual([
      { filter: null, sql: `t."deletedAt" IS NULL` },
      { filter: null, sql: `t."hiddenAt" IS NULL` },
      {
        filter: null,
        sql: `t."visibility" = ANY(CAST(["PUBLIC"] AS "ProfileVisibility"[]))`,
      },
      {
        filter: null,
        sql: `NOT (t."blockedProducers" @> ARRAY["p1"]::text[])`,
      },
      {
        filter: null,
        sql: `(t."isMinor" = false OR (t."guardianConsentStatus" = 'APPROVED' AND t."guardianSetupAt" IS NULL))`,
      },
    ]);
  });

  it("follows minorReachableWhere when the minor switch is on", () => {
    const minor = (verifiedProducer: boolean) =>
      rendered({ minors: { switchOn: true, verifiedProducer } })[4].sql;
    expect(minor(false)).toBe(`t."isMinor" = false`);
    expect(minor(true)).toBe(
      `(t."isMinor" = false OR (t."guardianConsentStatus" = 'APPROVED' AND t."guardianSetupAt" IS NOT NULL))`,
    );
  });

  it("searches both names with Arabic spelling variants folded, wildcards escaped", () => {
    const [q] = rendered({ nameQuery: "أمينة_%" }).slice(5);
    expect(q.filter).toBeNull();
    // أ folds to ا and ة to ه, the same fold the indexes are built on.
    expect(q.sql).toContain(`"%امينه\\\\_\\\\%%"`);
    expect(q.sql).toContain(`translate(t."displayName"`);
    expect(q.sql).toContain(`translate(t."stageName"`);
  });

  it("keeps the Later-list filters as rules that are never suggested", () => {
    const conditions = rendered({
      openToTravel: true,
      eyeColor: "BLACK",
      clothingSize: "S",
      skillLevels: [["بطلاقة", "لغة أم"], ["معتمد"]],
    }).slice(5);
    expect(conditions).toEqual([
      { filter: null, sql: `t."openToTravel" = true` },
      { filter: null, sql: `t."eyeColor" = CAST("BLACK" AS "EyeColor")` },
      {
        filter: null,
        sql: `t."clothingSize" = CAST("S" AS "ClothingSize")`,
      },
      {
        filter: null,
        sql: `(t."skillsDetailed" @> CAST("[{\\"level\\":\\"بطلاقة\\"}]" AS jsonb) OR t."skillsDetailed" @> CAST("[{\\"level\\":\\"لغة أم\\"}]" AS jsonb))`,
      },
      {
        filter: null,
        sql: `(t."skillsDetailed" @> CAST("[{\\"level\\":\\"معتمد\\"}]" AS jsonb))`,
      },
    ]);
  });
});

describe("searchConditions — filters", () => {
  it("adds one condition per filter, any of a list, in TalentCountFilter order", () => {
    const filters = rendered({
      hasReel: true,
      freeFrom: "2026-12-25",
      hairColors: ["BLACK", "BROWN"],
      builds: ["SLIM"],
      height: { min: 160 },
      dialects: ["EGYPTIAN", "SAIDI"],
      languages: ["English"],
      skills: ["Fencing"],
      ageRange: { min: 20 },
      gender: "OTHER",
      categories: ["MODEL"],
      governorates: ["Cairo", "Giza"],
    }).slice(5);
    expect(filters.map((c) => [c.filter, c.value])).toEqual([
      ["governorate", undefined],
      ["category", undefined],
      ["gender", undefined],
      ["age", undefined],
      ["skills", "Fencing"],
      ["languages", "English"],
      ["dialects", "EGYPTIAN"],
      ["dialects", "SAIDI"],
      ["height", undefined],
      ["build", undefined],
      ["hairColor", undefined],
      ["freeFrom", undefined],
      ["hasReel", undefined],
    ]);
    const sql = Object.fromEntries(filters.map((c) => [c.filter, c.sql]));
    expect(sql.governorate).toBe(
      `t."governorate" = ANY(CAST(["Cairo","Giza"] AS text[]))`,
    );
    // MODEL finds every modeling kind (matchingCategories).
    expect(sql.category).toContain(`"FASHION_MODEL"`);
    // OTHER finds NON_BINARY too (talentGendersFound).
    expect(sql.gender).toContain(`"NON_BINARY"`);
    expect(sql.build).toBe(`t."build" = ANY(CAST(["SLIM"] AS "BodyBuild"[]))`);
    expect(sql.hairColor).toBe(
      `t."hairColor" = ANY(CAST(["BLACK","BROWN"] AS "HairColor"[]))`,
    );
    expect(sql.height).toBe(
      `(t."heightCm" IS NOT NULL AND t."heightCm" >= 160)`,
    );
  });

  it("matches every skill and dialect asked for, each a condition of its own", () => {
    const filters = rendered({
      skills: ["Fencing", "Juggling"],
      dialects: ["SAIDI"],
    }).slice(5);
    expect(filters.map((c) => c.sql)).toEqual([
      `t."skills" @> ARRAY["Fencing"]::text[]`,
      `t."skills" @> ARRAY["Juggling"]::text[]`,
      `t."dialects" @> CAST(["SAIDI"] AS "Dialect"[])`,
    ]);
  });

  it("finds a language on the languages list in any spelling or code, or as a language skill", () => {
    const [language] = rendered({ languages: ["French"] }).slice(5);
    expect(language.sql).toContain(
      `t."languages" && CAST(["French","french","FRENCH","fr","FR"] AS text[])`,
    );
    expect(language.sql).toContain(`ss."levels" = 'LANG'`);
    expect(language.sql).toContain(`lower(s."labelEn") = "french"`);
  });

  it("reads free-from the way the profile shows availability", () => {
    const [free] = rendered({ freeFrom: "2026-12-25" }).slice(5);
    expect(free.sql).toBe(
      `(t."availabilityStatus" = 'OPEN' OR (t."availabilityStatus" = 'BUSY' AND (t."busyUntil" IS NULL OR t."busyUntil" < CAST("2026-12-25" AS date))) OR (t."availabilityStatus" IN ('LIMITED', 'NOT_AVAILABLE') AND t."availableFrom" <= CAST("2026-12-25" AS date)))`,
    );
    expect(free.blank).toEqual({
      sql: `(t."availabilityStatus" = 'LIMITED' AND t."availableFrom" IS NULL)`,
      missing: "FREE_FROM",
    });
  });

  it("lets exactly height, build, hair color and free-from be blank", () => {
    const blankable = rendered({
      governorates: ["Cairo"],
      categories: ["ACTOR"],
      gender: "FEMALE",
      ageRange: { max: 30 },
      skills: ["Fencing"],
      languages: ["English"],
      dialects: ["SAIDI"],
      height: { max: 180 },
      builds: ["SLIM"],
      hairColors: ["BLACK"],
      freeFrom: "2026-12-25",
      hasReel: true,
    }).filter((c) => c.blank);
    expect(blankable.map((c) => [c.filter, c.blank?.missing])).toEqual([
      ["height", "HEIGHT"],
      ["build", "BUILD"],
      ["hairColor", "HAIR_COLOR"],
      ["freeFrom", "FREE_FROM"],
    ]);
  });

  it("requires a reel the way a search row shows one", () => {
    const [reel] = rendered({ hasReel: true }).slice(5);
    expect(reel.sql).toBe(
      `EXISTS (SELECT 1 FROM "MediaAsset" m WHERE m."talentId" = t."id" AND m."deletedAt" IS NULL AND m."isShowreel" = true AND m."kind" = 'VIDEO')`,
    );
  });
});

describe("ageRangeSql (B3 and the hidden-age fix)", () => {
  it("adds nothing without a range", () => {
    expect(ageRangeSql({}, NOW)).toBeNull();
    expect(ageRangeSql({ min: undefined, max: undefined }, NOW)).toBeNull();
    expect(rendered({ ageRange: {} })).toHaveLength(5);
  });

  it("matches an adult's playing age by overlap, minors and adults who show their age on dob", () => {
    const sql = render(ageRangeSql({ min: 25, max: 35 }, NOW)!);
    const cutoff = JSON.stringify(CUTOFF.toISOString());
    const at = (iso: string) =>
      `(CAST(${JSON.stringify(iso)} AS timestamptz) AT TIME ZONE 'UTC')`;
    expect(sql).toBe(
      `((t."isMinor" = false AND t."dob" <= ${at(JSON.parse(cutoff))} AND t."playingAgeMin" IS NOT NULL AND t."playingAgeMax" IS NOT NULL AND t."playingAgeMin" <= 35 AND t."playingAgeMax" >= 25)` +
        ` OR ` +
        `((t."isMinor" = true OR t."dob" > ${at(JSON.parse(cutoff))} OR (t."hideAge" = false AND (t."playingAgeMin" IS NULL OR t."playingAgeMax" IS NULL))) AND t."dob" >= ${at(dobBound(36))} AND t."dob" <= ${at(dobBound(25))}))`,
    );
  });

  it("drops the open end on both branches", () => {
    const onlyMin = render(ageRangeSql({ min: 30 }, NOW)!);
    expect(onlyMin).toContain(`t."playingAgeMax" >= 30`);
    expect(onlyMin).not.toContain(`t."playingAgeMin" <=`);
    expect(onlyMin).toContain(dobBound(30));
    expect(onlyMin).not.toContain(`t."dob" >= `);

    const onlyMax = render(ageRangeSql({ max: 40 }, NOW)!);
    expect(onlyMax).toContain(`t."playingAgeMin" <= 40`);
    expect(onlyMax).not.toContain(`t."playingAgeMax" >=`);
    expect(onlyMax).toContain(dobBound(41));
    expect(onlyMax).not.toContain(`t."dob" <= "${dobBound(41)}"`);
  });

  it("never finds an adult who hides their age and gave no playing age", () => {
    const sql = render(ageRangeSql({ min: 30, max: 40 }, NOW)!);
    // The playing-age branch needs both ends; the dob branch lets an adult
    // in only with hideAge off.
    const [playing, byDob] = sql.split(" OR ((");
    expect(playing).not.toContain("hideAge");
    expect(byDob).toContain(`t."hideAge" = false AND`);
  });
});

describe("exact, loose and dropped conditions", () => {
  const conditions = searchConditions(
    {
      ...BASE,
      governorates: ["Cairo"],
      skills: ["Fencing", "Juggling"],
      height: { min: 160 },
      builds: ["SLIM"],
    },
    NOW,
  );

  it("takes the blank side only in the loose (maybe) set", () => {
    expect(render(exactSql(conditions))).not.toContain(`t."heightCm" IS NULL`);
    expect(render(looseSql(conditions))).toContain(
      `((t."heightCm" IS NOT NULL AND t."heightCm" >= 160) OR t."heightCm" IS NULL)`,
    );
    expect(render(looseSql(conditions))).toContain(
      `(t."build" = ANY(CAST(["SLIM"] AS "BodyBuild"[])) OR t."build" IS NULL)`,
    );
  });

  it("tells an exact row from a maybe on the blank-able filters alone", () => {
    expect(render(exactOnBlankableSql(conditions))).toBe(
      `(COALESCE((t."heightCm" IS NOT NULL AND t."heightCm" >= 160), false) AND COALESCE(t."build" = ANY(CAST(["SLIM"] AS "BodyBuild"[])), false))`,
    );
  });

  it("drops one filter, or one value of a list filter, and keeps the rules", () => {
    const without = render(
      withoutSql(conditions, { filter: "skills", value: "Fencing" }),
    );
    expect(without).not.toContain(`"Fencing"`);
    expect(without).toContain(`"Juggling"`);
    expect(without).toContain(`t."deletedAt" IS NULL`);
    const noPlace = render(withoutSql(conditions, { filter: "governorate" }));
    expect(noPlace).not.toContain(`"governorate"`);
    expect(noPlace).toContain(`"Fencing"`);
  });

  it("offers each filter, and each value of a list, once, in order", () => {
    expect(droppableFilters(conditions)).toEqual([
      { filter: "governorate" },
      { filter: "skills", value: "Fencing" },
      { filter: "skills", value: "Juggling" },
      { filter: "height" },
      { filter: "build" },
    ]);
    expect(droppableFilters(searchConditions(BASE, NOW))).toEqual([]);
  });
});

describe("orderKeys and afterSql", () => {
  const kinds = (order: Parameters<typeof orderKeys>[0]) =>
    orderKeys(order, []).map((k) => `${k.kind} ${k.direction}`);

  it("keeps the order the search always had", () => {
    expect(kinds({ sort: "DEFAULT", maybe: false, readyTabs: null })).toEqual([
      "time DESC",
      "id DESC",
    ]);
    expect(
      kinds({ sort: "DEFAULT", maybe: false, readyTabs: ["ACTING"] }),
    ).toEqual(["rank ASC", "time DESC", "id DESC"]);
  });

  it("adds the maybe tier first and completeness for BEST_FIT", () => {
    expect(kinds({ sort: "BEST_FIT", maybe: true, readyTabs: "ANY" })).toEqual([
      "rank ASC",
      "rank ASC",
      "int DESC",
      "time DESC",
      "id DESC",
    ]);
    expect(kinds({ sort: "RECENT", maybe: true, readyTabs: null })).toEqual([
      "rank ASC",
      "time DESC",
      "id DESC",
    ]);
  });

  it("reads ready as any of the tabs, or any tab at all", () => {
    const [some] = orderKeys(
      { sort: "DEFAULT", maybe: false, readyTabs: ["ACTING", "MODELING"] },
      [],
    );
    expect(render(some.sql)).toBe(
      `(CASE WHEN t."readyTabs" && CAST(["ACTING","MODELING"] AS "ProfileTab"[]) THEN 0 ELSE 1 END)`,
    );
    const [any] = orderKeys(
      { sort: "BEST_FIT", maybe: false, readyTabs: "ANY" },
      [],
    );
    expect(render(any.sql)).toBe(
      `(CASE WHEN cardinality(t."readyTabs") > 0 THEN 0 ELSE 1 END)`,
    );
  });

  it("bounds a page strictly after the last row, key by key", () => {
    const keys = orderKeys(
      { sort: "DEFAULT", maybe: false, readyTabs: ["ACTING"] },
      [],
    );
    const at = new Date("2026-12-19T10:00:00.000Z");
    const ts = `(CAST("2026-12-19T10:00:00.000Z" AS timestamptz) AT TIME ZONE 'UTC')`;
    const rank = `(CASE WHEN t."readyTabs" && CAST(["ACTING"] AS "ProfileTab"[]) THEN 0 ELSE 1 END)`;
    expect(render(afterSql(keys, [1, at, "t9"]))).toBe(
      `((${rank} > 1) OR (${rank} = 1 AND t."lastActiveAt" < ${ts}) OR (${rank} = 1 AND t."lastActiveAt" = ${ts} AND t."id" < "t9"))`,
    );
  });
});
