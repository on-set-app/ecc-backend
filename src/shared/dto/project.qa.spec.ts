import {
  AddRoleInput,
  CreateProjectInput,
  ROLE_HEIGHT_CM_MAX,
  ROLE_HEIGHT_CM_MIN,
  ROLE_WEIGHT_KG_MAX,
  ROLE_WEIGHT_KG_MIN,
  UpdateProjectInput,
  UpdateRoleInput,
} from "./project";
import { CreateTalentProfileInput } from "./talent";

// =============================================================================
// QA 2026-11-02 — project/role DTO rules that used to reach the app as raw
// English or not at all: city is a taxonomy value of its governorate, an
// adult role cannot target minors, and past dates carry a code.
// =============================================================================

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (offsetMs: number): string =>
  new Date(Date.now() + offsetMs).toISOString();

const BASE = {
  title: "Feature film",
  type: "FILM",
  description: "A long enough description for the schema to accept it.",
  city: "Cairo",
  governorate: "Cairo",
} as const;

const ROLE = {
  title: "Lead",
  gender: "MALE",
  category: "ACTOR",
  payStatus: "PAID",
  description: "A long enough role description.",
} as const;

type Issue = { params?: { appCode?: string }; path: (string | number)[] };
function appCodes(result: { success: boolean; error?: { issues: Issue[] } }) {
  return (result.error?.issues ?? []).map((i) => i.params?.appCode);
}

describe("project city", () => {
  it("accepts a taxonomy city of the governorate", () => {
    expect(
      CreateProjectInput.safeParse({
        ...BASE,
        governorate: "Giza",
        city: "Sheikh Zayed",
      }).success,
    ).toBe(true);
  });

  it.each([
    ["free text", { city: "my flat on 26th of July st" }],
    ["contact details", { city: "call 01012345678" }],
    ["a city of another governorate", { city: "Maadi", governorate: "Giza" }],
  ])("rejects %s with PROJECT_CITY_INVALID", (_label, patch) => {
    const r = CreateProjectInput.safeParse({ ...BASE, ...patch });
    expect(r.success).toBe(false);
    expect(appCodes(r)).toContain("PROJECT_CITY_INVALID");
  });

  it("rejects a non-taxonomy city on update", () => {
    const r = UpdateProjectInput.safeParse({ city: "Somewhere" });
    expect(appCodes(r)).toContain("PROJECT_CITY_INVALID");
  });
});

// Production round 2 (decision 6): the location moved to the wizard's second
// step, so a draft opens without one. Submit is where it becomes required
// (PROJECT_LOCATION_REQUIRED, ProjectService.submit).
describe("project location is optional at create", () => {
  const { city: _city, governorate: _governorate, ...NO_LOCATION } = BASE;

  it("opens a draft with neither city nor governorate", () => {
    const r = CreateProjectInput.safeParse(NO_LOCATION);
    expect(r.success).toBe(true);
    expect(r.data).not.toHaveProperty("city");
    expect(r.data).not.toHaveProperty("governorate");
  });

  it("accepts a governorate on its own", () => {
    expect(
      CreateProjectInput.safeParse({ ...NO_LOCATION, governorate: "Giza" })
        .success,
    ).toBe(true);
  });

  it("still checks a city sent without a governorate against the taxonomy", () => {
    expect(
      CreateProjectInput.safeParse({ ...NO_LOCATION, city: "Sheikh Zayed" })
        .success,
    ).toBe(true);
    const r = CreateProjectInput.safeParse({
      ...NO_LOCATION,
      city: "my flat on 26th of July st",
    });
    expect(appCodes(r)).toContain("PROJECT_CITY_INVALID");
  });

  it("still refuses a governorate outside the taxonomy", () => {
    expect(
      CreateProjectInput.safeParse({ ...NO_LOCATION, governorate: "Atlantis" })
        .success,
    ).toBe(false);
  });

  it("does not let an update clear a location (null is not a value)", () => {
    expect(UpdateProjectInput.safeParse({ city: null }).success).toBe(false);
    expect(UpdateProjectInput.safeParse({ governorate: null }).success).toBe(
      false,
    );
  });
});

describe("past dates carry PROJECT_DATE_IN_PAST", () => {
  it("on create", () => {
    const r = CreateProjectInput.safeParse({
      ...BASE,
      shootStart: iso(-3 * DAY_MS),
    });
    expect(appCodes(r)).toContain("PROJECT_DATE_IN_PAST");
  });

  it("on update", () => {
    const r = UpdateProjectInput.safeParse({ shootEnd: iso(-3 * DAY_MS) });
    expect(appCodes(r)).toContain("PROJECT_DATE_IN_PAST");
  });

  it("but not for the apply deadline, which the service judges by Cairo day (round 4, G)", () => {
    // Re-sending a live project's stored (past) deadline must not fail here:
    // the service only checks a deadline that actually changed.
    const r = UpdateProjectInput.safeParse({ applyDeadline: iso(-3 * DAY_MS) });
    expect(r.success).toBe(true);
  });
});

describe("ADULT roles target 18+", () => {
  it("rejects ageMin below 18 with ROLE_AGE_BELOW_ADULT", () => {
    const r = AddRoleInput.safeParse({
      ...ROLE,
      ageGroup: "ADULT",
      ageMin: 14,
      ageMax: 17,
    });
    expect(r.success).toBe(false);
    expect(appCodes(r)).toContain("ROLE_AGE_BELOW_ADULT");
  });

  it("accepts an adult range", () => {
    expect(
      AddRoleInput.safeParse({ ...ROLE, ageGroup: "ADULT", ageMin: 18 })
        .success,
    ).toBe(true);
  });

  it("rejects the same thing inside one update patch", () => {
    const r = UpdateRoleInput.safeParse({ ageGroup: "ADULT", ageMin: 12 });
    expect(appCodes(r)).toContain("ROLE_AGE_BELOW_ADULT");
  });

  // 2026-11-02 decision: ON-SET has no minor roles, whatever the ageGroup.
  it("rejects an under-18 range with no ageGroup", () => {
    const r = AddRoleInput.safeParse({ ...ROLE, ageMin: 14, ageMax: 17 });
    expect(appCodes(r)).toContain("ROLE_AGE_BELOW_ADULT");
  });

  it("rejects an under-18 ageMax alone", () => {
    const r = AddRoleInput.safeParse({ ...ROLE, ageMax: 16 });
    expect(appCodes(r)).toContain("ROLE_AGE_BELOW_ADULT");
  });

  it("rejects an under-18 bound in a patch without ageGroup", () => {
    const r = UpdateRoleInput.safeParse({ ageMin: 12 });
    expect(appCodes(r)).toContain("ROLE_AGE_BELOW_ADULT");
  });

  it("refuses ageGroup KID on create and update", () => {
    expect(AddRoleInput.safeParse({ ...ROLE, ageGroup: "KID" }).success).toBe(
      false,
    );
    expect(UpdateRoleInput.safeParse({ ageGroup: "KID" }).success).toBe(false);
  });
});

// Production round 2 (decision 14): a role may ask for a height and/or weight
// range. Same bounds as the talent's own fields, each side optional, min ≤ max.
describe("role height and weight ranges", () => {
  it("accepts either side alone, both, or neither", () => {
    for (const range of [
      {},
      { heightMinCm: 170 },
      { heightMaxCm: 190 },
      { heightMinCm: 170, heightMaxCm: 190, weightMinKg: 55, weightMaxKg: 80 },
      { weightMaxKg: 70 },
    ]) {
      expect(AddRoleInput.safeParse({ ...ROLE, ...range }).success).toBe(true);
    }
  });

  it.each([
    ["height below 100 cm", { heightMinCm: 99 }],
    ["height above 230 cm", { heightMaxCm: 231 }],
    ["weight below 30 kg", { weightMinKg: 29 }],
    ["weight above 200 kg", { weightMaxKg: 201 }],
    ["a fractional height", { heightMinCm: 170.5 }],
  ])("refuses %s", (_label, range) => {
    expect(AddRoleInput.safeParse({ ...ROLE, ...range }).success).toBe(false);
  });

  it("matches the talent's own bounds exactly", () => {
    // A role range a talent cannot be inside would be a brief nobody fits.
    const base = {
      displayName: "Sara Test",
      dob: "1995-01-01T00:00:00.000Z",
      gender: "FEMALE",
      governorate: "Cairo",
      categories: ["ACTOR"],
    };
    for (const [heightCm, weightKg] of [
      [100, 30],
      [230, 200],
    ]) {
      expect(
        CreateTalentProfileInput.safeParse({ ...base, heightCm, weightKg })
          .success,
      ).toBe(true);
      expect(
        AddRoleInput.safeParse({
          ...ROLE,
          heightMinCm: heightCm,
          weightMinKg: weightKg,
        }).success,
      ).toBe(true);
    }
    expect(ROLE_HEIGHT_CM_MIN).toBe(100);
    expect(ROLE_HEIGHT_CM_MAX).toBe(230);
    expect(ROLE_WEIGHT_KG_MIN).toBe(30);
    expect(ROLE_WEIGHT_KG_MAX).toBe(200);
  });

  it.each([
    ["heightMaxCm", { heightMinCm: 190, heightMaxCm: 170 }],
    ["weightMaxKg", { weightMinKg: 80, weightMaxKg: 60 }],
  ])(
    "refuses an inverted range on %s, on create and in one patch",
    (path, range) => {
      const created = AddRoleInput.safeParse({ ...ROLE, ...range });
      expect(created.success).toBe(false);
      expect(created.error?.issues.map((i) => i.path[0])).toContain(path);
      const patched = UpdateRoleInput.safeParse(range);
      expect(patched.success).toBe(false);
      expect(patched.error?.issues.map((i) => i.path[0])).toContain(path);
    },
  );

  it("lets a patch clear a side with null", () => {
    expect(
      UpdateRoleInput.safeParse({ heightMinCm: null, weightMaxKg: null })
        .success,
    ).toBe(true);
  });
});
