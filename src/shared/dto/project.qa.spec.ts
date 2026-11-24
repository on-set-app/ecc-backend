import {
  AddRoleInput,
  CreateProjectInput,
  UpdateProjectInput,
  UpdateRoleInput,
} from "./project";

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
    const r = UpdateProjectInput.safeParse({ applyDeadline: iso(-3 * DAY_MS) });
    expect(appCodes(r)).toContain("PROJECT_DATE_IN_PAST");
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
