import { z } from "zod";

import {
  coerceGender,
  coerceProfileVisibility,
  coerceRoleGender,
  coerceTravelReadiness,
  GenderValues,
  ProfileVisibilityValues,
  TravelReadinessValues,
} from "../enums";

import { DiscoverRolesQuery } from "./discovery";
import { AddRoleInput, UpdateRoleInput } from "./project";
import { SavedSearchFilters } from "./saved-search";
import {
  SKILL_LEVEL_CRITERIA,
  SkillLevelCriterionValues,
} from "./skill-level-criteria";
import {
  AVAILABLE_FROM_MAX_DAYS_AHEAD,
  coerceAvailabilityWrite,
  CreateTalentProfileInput,
  isAvailableFromInRange,
  TalentSearchQuery,
  UpdateTalentPrivacyInput,
  UpdateTalentProfileInput,
} from "./talent";

// =============================================================================
// UX phase B3a — the new value lists on the wire. An old app's values are
// accepted and mapped at the input boundary (docs/ux-phase/B3a-value-lists.md
// has the full table). Day rules read the clock, so every test runs at
// 2026-12-19 10:00 UTC (12:00 in Cairo).
// =============================================================================

const NOW = new Date("2026-12-19T10:00:00.000Z");

beforeAll(() => {
  jest.useFakeTimers({ now: NOW });
});
afterAll(() => {
  jest.useRealTimers();
});

const BASE = {
  displayName: "Salma",
  gender: "FEMALE",
  dob: "1998-03-01T00:00:00.000Z",
  governorate: "Cairo",
  categories: ["ACTOR"],
} as const;

type ParseBody = (
  body: object,
) => z.SafeParseReturnType<unknown, Record<string, unknown>>;

const BOTH: readonly (readonly [string, ParseBody])[] = [
  [
    "create",
    (body) => CreateTalentProfileInput.safeParse({ ...BASE, ...body }),
  ],
  ["update", (body) => UpdateTalentProfileInput.safeParse(body)],
];

function issuePaths(result: z.SafeParseReturnType<unknown, unknown>): string[] {
  return result.success ? [] : result.error.issues.map((i) => i.path.join("."));
}

function parsed<T>(result: z.SafeParseReturnType<unknown, T>): T {
  if (!result.success) throw result.error;
  return result.data;
}

/** The current rungs of each scale, lowest first. */
const CURRENT_RUNGS = {
  LANG: ["مبتدئ", "متوسط", "بطلاقة", "لغة أم"],
  PRO: ["خبرة بسيطة", "خبرة متوسطة", "متقدم"],
  BACKGROUND: ["على دراية", "اشتغلت فيه", "مؤهل"],
  LICENCE: ["من غير رخصة", "رخصة منتهية", "معايا رخصة"],
  STUNT: ["من غير تأهيل", "تحت التدريب", "معتمد"],
  ACCENT: ["بتمرن", "جاهز للأداء"],
} as const;

describe("value list coercion", () => {
  it("maps every old gender, and keeps the current ones", () => {
    expect(coerceGender("OTHER")).toBe("PREFER_NOT_TO_SAY");
    expect(coerceRoleGender("OTHER")).toBe("NON_BINARY");
    for (const value of GenderValues) {
      expect(coerceGender(value)).toBe(value);
      expect(coerceRoleGender(value)).toBe(value);
    }
  });

  it("maps APPLICATIONS_ONLY to HIDDEN, the only value that does not widen", () => {
    expect(coerceProfileVisibility("APPLICATIONS_ONLY")).toBe("HIDDEN");
    for (const value of ProfileVisibilityValues) {
      expect(coerceProfileVisibility(value)).toBe(value);
    }
  });

  it("maps INTERNATIONAL to ALL_EGYPT", () => {
    expect(coerceTravelReadiness("INTERNATIONAL")).toBe("ALL_EGYPT");
    for (const value of TravelReadinessValues) {
      expect(coerceTravelReadiness(value)).toBe(value);
    }
  });

  it("maps an old availability write", () => {
    expect(
      coerceAvailabilityWrite({
        availabilityStatus: "BUSY",
        busyUntil: "2026-12-31",
      }),
    ).toEqual({
      availabilityStatus: "NOT_AVAILABLE",
      availableFrom: "2027-01-01",
    });
    expect(coerceAvailabilityWrite({ availabilityStatus: "BUSY" })).toEqual({
      availabilityStatus: "NOT_AVAILABLE",
      availableFrom: null,
    });
    expect(
      coerceAvailabilityWrite({ availabilityStatus: "NOT_LOOKING" }),
    ).toEqual({ availabilityStatus: "NOT_AVAILABLE", availableFrom: null });
    expect(coerceAvailabilityWrite({ availabilityStatus: "OPEN" })).toEqual({
      availabilityStatus: "OPEN",
      availableFrom: null,
    });
    expect(
      coerceAvailabilityWrite({
        availabilityStatus: "LIMITED",
        availableFrom: "2027-01-05",
      }),
    ).toEqual({ availabilityStatus: "LIMITED", availableFrom: "2027-01-05" });
    expect(coerceAvailabilityWrite({ availabilityStatus: null })).toEqual({
      availabilityStatus: null,
      availableFrom: null,
    });
    expect(
      coerceAvailabilityWrite({ availabilityStatus: undefined, chestCm: 90 }),
    ).toEqual({ chestCm: 90 });
  });

  it("reads availableFrom as after today, up to the day limit", () => {
    const today = "2026-12-19";
    expect(isAvailableFromInRange("2026-12-20", today)).toBe(true);
    expect(isAvailableFromInRange("2026-12-19", today)).toBe(false);
    // 366 days ahead: an old app's busyUntil of today + 365, plus one.
    expect(AVAILABLE_FROM_MAX_DAYS_AHEAD).toBe(366);
    expect(isAvailableFromInRange("2027-12-20", today)).toBe(true);
    expect(isAvailableFromInRange("2027-12-21", today)).toBe(false);
    expect(isAvailableFromInRange("2027-02-30", today)).toBe(false);
  });
});

describe.each(BOTH)("talent profile %s — gender", (_, parse) => {
  it.each([
    ["MALE", "MALE"],
    ["FEMALE", "FEMALE"],
    ["NON_BINARY", "NON_BINARY"],
    ["PREFER_NOT_TO_SAY", "PREFER_NOT_TO_SAY"],
    ["OTHER", "PREFER_NOT_TO_SAY"],
  ])("takes %s and stores %s", (gender, stored) => {
    expect(parsed(parse({ gender })).gender).toBe(stored);
  });

  it("refuses an unknown gender", () => {
    expect(issuePaths(parse({ gender: "UNKNOWN" }))).toEqual(["gender"]);
  });
});

describe.each(BOTH)("talent profile %s — availability", (_, parse) => {
  it("maps an old app's BUSY + busyUntil to NOT_AVAILABLE from the next day", () => {
    const data = parsed(
      parse({ availabilityStatus: "BUSY", busyUntil: "2027-01-15" }),
    );
    expect(data).toMatchObject({
      availabilityStatus: "NOT_AVAILABLE",
      availableFrom: "2027-01-16",
    });
    expect(data).not.toHaveProperty("busyUntil");
  });

  it("maps NOT_LOOKING to NOT_AVAILABLE with no date", () => {
    expect(parsed(parse({ availabilityStatus: "NOT_LOOKING" }))).toMatchObject({
      availabilityStatus: "NOT_AVAILABLE",
      availableFrom: null,
    });
  });

  it("keeps the old app's busyUntil rules", () => {
    expect(issuePaths(parse({ availabilityStatus: "BUSY" }))).toEqual([
      "busyUntil",
    ]);
    expect(
      issuePaths(
        parse({ availabilityStatus: "BUSY", busyUntil: "2026-12-10" }),
      ),
    ).toEqual(["busyUntil"]);
    expect(
      issuePaths(
        parse({ availabilityStatus: "OPEN", busyUntil: "2027-01-15" }),
      ),
    ).toEqual(["busyUntil"]);
  });

  it.each(["LIMITED", "NOT_AVAILABLE"])(
    "takes %s with or without an availableFrom day",
    (availabilityStatus) => {
      expect(
        parsed(parse({ availabilityStatus, availableFrom: "2027-01-10" })),
      ).toMatchObject({ availabilityStatus, availableFrom: "2027-01-10" });
      expect(parsed(parse({ availabilityStatus }))).toMatchObject({
        availabilityStatus,
        availableFrom: null,
      });
      expect(
        parsed(parse({ availabilityStatus, availableFrom: null })),
      ).toMatchObject({ availabilityStatus, availableFrom: null });
    },
  );

  it.each(["OPEN", "BUSY", "NOT_LOOKING", null])(
    "refuses an availableFrom day with %s",
    (availabilityStatus) => {
      expect(
        issuePaths(
          parse({
            availabilityStatus,
            busyUntil: availabilityStatus === "BUSY" ? "2027-01-15" : undefined,
            availableFrom: "2027-01-10",
          }),
        ),
      ).toEqual(["availableFrom"]);
    },
  );

  it("refuses an availableFrom without a status", () => {
    expect(issuePaths(parse({ availableFrom: "2027-01-10" }))).toEqual([
      "availableFrom",
    ]);
  });

  it("refuses an availableFrom that is not after today, or too far ahead", () => {
    for (const availableFrom of [
      "2026-12-01",
      "2028-01-01",
      "2027-02-30",
      "soon",
    ]) {
      expect(
        new Set(
          issuePaths(parse({ availabilityStatus: "LIMITED", availableFrom })),
        ),
      ).toEqual(new Set(["availableFrom"]));
    }
  });

  it("refuses an unknown status", () => {
    expect(issuePaths(parse({ availabilityStatus: "AWAY" }))).toEqual([
      "availabilityStatus",
    ]);
  });
});

describe.each(BOTH)("talent profile %s — travel", (_, parse) => {
  it("maps an old app's INTERNATIONAL to ALL_EGYPT", () => {
    expect(
      parsed(parse({ travelReadiness: "INTERNATIONAL" })).travelReadiness,
    ).toBe("ALL_EGYPT");
  });

  it("takes SELECTED_GOVERNORATES with its list, de-duplicated", () => {
    expect(
      parsed(
        parse({
          travelReadiness: "SELECTED_GOVERNORATES",
          travelGovernorates: ["Giza", "Alexandria", "Giza"],
        }),
      ),
    ).toMatchObject({
      travelReadiness: "SELECTED_GOVERNORATES",
      travelGovernorates: ["Giza", "Alexandria"],
    });
  });

  it("takes SELECTED_GOVERNORATES alone (an old build re-sending what it read)", () => {
    expect(
      parsed(parse({ travelReadiness: "SELECTED_GOVERNORATES" })),
    ).toMatchObject({ travelReadiness: "SELECTED_GOVERNORATES" });
  });

  it("refuses SELECTED_GOVERNORATES with an empty list", () => {
    for (const travelGovernorates of [[], null]) {
      expect(
        issuePaths(
          parse({
            travelReadiness: "SELECTED_GOVERNORATES",
            travelGovernorates,
          }),
        ),
      ).toEqual(["travelGovernorates"]);
    }
  });

  it("refuses a list with any other readiness, or without one", () => {
    for (const travelReadiness of ["ALL_EGYPT", "OWN_GOVERNORATE", null]) {
      expect(
        issuePaths(parse({ travelReadiness, travelGovernorates: ["Giza"] })),
      ).toEqual(["travelGovernorates"]);
    }
    expect(issuePaths(parse({ travelGovernorates: ["Giza"] }))).toEqual([
      "travelGovernorates",
    ]);
  });

  it("clears with an empty list or null alongside another readiness", () => {
    expect(
      parsed(parse({ travelReadiness: "ALL_EGYPT", travelGovernorates: [] })),
    ).toMatchObject({ travelReadiness: "ALL_EGYPT", travelGovernorates: [] });
  });

  it("refuses an unknown governorate", () => {
    expect(
      issuePaths(
        parse({
          travelReadiness: "SELECTED_GOVERNORATES",
          travelGovernorates: ["Atlantis"],
        }),
      ),
    ).toEqual(["travelGovernorates.0"]);
  });
});

describe.each(BOTH)("talent profile %s — look", (_, parse) => {
  it("takes the new build, eye and hair values", () => {
    expect(
      parsed(
        parse({ build: "ATHLETIC", eyeColor: "BLACK", hairColor: "BALD" }),
      ),
    ).toMatchObject({
      build: "ATHLETIC",
      eyeColor: "BLACK",
      hairColor: "BALD",
    });
    expect(
      parsed(parse({ build: null, hairColor: "DARK_BROWN" })),
    ).toMatchObject({ build: null, hairColor: "DARK_BROWN" });
  });

  it("refuses an unknown build", () => {
    expect(issuePaths(parse({ build: "HUGE" }))).toEqual(["build"]);
  });
});

describe("PATCH /v1/talents/me/privacy", () => {
  it("maps an old app's APPLICATIONS_ONLY to HIDDEN", () => {
    expect(
      UpdateTalentPrivacyInput.parse({ visibility: "APPLICATIONS_ONLY" }),
    ).toEqual({ visibility: "HIDDEN" });
  });

  it("takes VERIFIED_PRODUCERS", () => {
    expect(
      UpdateTalentPrivacyInput.parse({ visibility: "VERIFIED_PRODUCERS" }),
    ).toEqual({ visibility: "VERIFIED_PRODUCERS" });
  });

  it("refuses an unknown visibility", () => {
    expect(
      UpdateTalentPrivacyInput.safeParse({ visibility: "FRIENDS" }).success,
    ).toBe(false);
  });
});

describe("GET /v1/talents — new filters", () => {
  it("maps an old app's gender OTHER to PREFER_NOT_TO_SAY", () => {
    expect(TalentSearchQuery.parse({ gender: "OTHER" }).gender).toBe(
      "PREFER_NOT_TO_SAY",
    );
    expect(TalentSearchQuery.parse({ gender: "NON_BINARY" }).gender).toBe(
      "NON_BINARY",
    );
  });

  it("takes each look filter", () => {
    expect(
      TalentSearchQuery.parse({
        eyeColor: "BLACK",
        hairColor: "DARK_BROWN",
        build: "SLIM",
        clothingSize: "M",
      }),
    ).toMatchObject({
      eyeColor: "BLACK",
      hairColor: "DARK_BROWN",
      build: "SLIM",
      clothingSize: "M",
    });
  });

  it("refuses an unknown look value", () => {
    for (const [key, value] of [
      ["eyeColor", "PURPLE"],
      ["hairColor", "GREEN"],
      ["build", "HUGE"],
      ["clothingSize", "XXXXL"],
    ]) {
      expect(issuePaths(TalentSearchQuery.safeParse({ [key]: value }))).toEqual(
        [key],
      );
    }
  });

  it.each(SkillLevelCriterionValues)(
    "takes every current rung as %s",
    (criterion) => {
      const scale = SKILL_LEVEL_CRITERIA[criterion];
      const rungs = CURRENT_RUNGS[scale];
      for (const rung of rungs) {
        expect(TalentSearchQuery.parse({ [criterion]: rung })[criterion]).toBe(
          rung,
        );
      }
    },
  );

  it("refuses a legacy level or another scale's level as a filter", () => {
    expect(
      issuePaths(TalentSearchQuery.safeParse({ experienceLevel: "هوبي" })),
    ).toEqual(["experienceLevel"]);
    expect(
      issuePaths(TalentSearchQuery.safeParse({ languageLevel: "مؤهل" })),
    ).toEqual(["languageLevel"]);
    expect(
      issuePaths(TalentSearchQuery.safeParse({ licenceLevel: "" })),
    ).toEqual(["licenceLevel"]);
  });
});

describe("role criteria (POST /v1/projects/:projectId/roles, PATCH /v1/roles/:id)", () => {
  const ROLE = {
    title: "Lead",
    gender: "FEMALE",
    category: "ACTOR",
    payStatus: "PAID",
    description: "A lead role in a feature film shot in Cairo.",
  } as const;
  const CRITERIA = {
    eyeColor: "BLACK",
    hairColor: "BALD",
    build: "BROAD",
    clothingSize: "L",
    languageLevel: "بطلاقة",
    experienceLevel: "خبرة متوسطة",
    professionalLevel: "مؤهل",
    licenceLevel: "معايا رخصة",
    stuntLevel: "معتمد",
    accentLevel: "جاهز للأداء",
  } as const;

  it("takes every criterion on create and on update", () => {
    expect(AddRoleInput.parse({ ...ROLE, ...CRITERIA })).toMatchObject(
      CRITERIA,
    );
    expect(UpdateRoleInput.parse(CRITERIA)).toMatchObject(CRITERIA);
  });

  it("leaves criteria out when not sent, and clears with null", () => {
    const created = AddRoleInput.parse(ROLE);
    for (const key of Object.keys(CRITERIA)) {
      expect(created).not.toHaveProperty(key);
    }
    const cleared = Object.fromEntries(
      Object.keys(CRITERIA).map((key) => [key, null]),
    );
    expect(UpdateRoleInput.parse(cleared)).toEqual(cleared);
  });

  it("refuses a legacy level, another scale's level or an unknown look value", () => {
    for (const [key, value] of [
      ["experienceLevel", "احترافي"],
      ["licenceLevel", "محترف"],
      ["languageLevel", "معتمد"],
      ["stuntLevel", "بطلاقة"],
      ["eyeColor", "PURPLE"],
      ["build", "TALL"],
    ]) {
      expect(
        issuePaths(AddRoleInput.safeParse({ ...ROLE, [key]: value })),
      ).toEqual([key]);
      expect(issuePaths(UpdateRoleInput.safeParse({ [key]: value }))).toEqual([
        key,
      ]);
    }
  });

  it("keeps role gender writes to MALE / FEMALE", () => {
    for (const gender of ["NON_BINARY", "PREFER_NOT_TO_SAY", "OTHER"]) {
      expect(issuePaths(AddRoleInput.safeParse({ ...ROLE, gender }))).toEqual([
        "gender",
      ]);
    }
  });
});

describe("role feed gender filter (GET /v1/discover/roles, saved searches)", () => {
  it("maps an old app's OTHER to NON_BINARY, as the roles that held it were", () => {
    expect(DiscoverRolesQuery.parse({ gender: "OTHER" }).gender).toBe(
      "NON_BINARY",
    );
    expect(SavedSearchFilters.parse({ gender: "OTHER" })).toEqual({
      gender: "NON_BINARY",
    });
    expect(DiscoverRolesQuery.parse({ gender: "FEMALE" }).gender).toBe(
      "FEMALE",
    );
  });
});
