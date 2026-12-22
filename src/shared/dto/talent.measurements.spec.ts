import {
  CreateTalentProfileInput,
  INSEAM_CM_MAX,
  INSEAM_CM_MIN,
  SHOULDERS_CM_MAX,
  SHOULDERS_CM_MIN,
  TalentPublicView,
  UpdateTalentProfileInput,
} from "./talent";

// =============================================================================
// UX phase B3b — inseam, shoulders and top size on POST / PATCH
// /v1/talents/me: optional, absent leaves the value, null erases it.
// =============================================================================

const BASE = {
  displayName: "Salma",
  gender: "FEMALE",
  dob: "1998-03-01T00:00:00.000Z",
  governorate: "Cairo",
  categories: ["ACTOR"],
} as const;

const issuePaths = (r: { success: boolean; error?: unknown }): string[] =>
  r.success
    ? []
    : (r.error as { issues: { path: (string | number)[] }[] }).issues.map((i) =>
        i.path.join("."),
      );

describe("talent measurements (UX phase B3b)", () => {
  it("accepts the bounds and every clothing size", () => {
    for (const body of [
      { inseamCm: INSEAM_CM_MIN, shouldersCm: SHOULDERS_CM_MIN, topSize: "XS" },
      {
        inseamCm: INSEAM_CM_MAX,
        shouldersCm: SHOULDERS_CM_MAX,
        topSize: "XXL",
      },
      { topSize: "M" },
    ]) {
      expect(UpdateTalentProfileInput.safeParse(body).success).toBe(true);
      expect(
        CreateTalentProfileInput.safeParse({ ...BASE, ...body }).success,
      ).toBe(true);
    }
  });

  it("keeps null (erase) and leaves absent keys absent", () => {
    const erased = UpdateTalentProfileInput.parse({
      inseamCm: null,
      shouldersCm: null,
      topSize: null,
    });
    expect(erased).toMatchObject({
      inseamCm: null,
      shouldersCm: null,
      topSize: null,
    });
    const untouched = UpdateTalentProfileInput.parse({ bio: "hi" });
    expect(untouched).not.toHaveProperty("inseamCm");
    expect(untouched).not.toHaveProperty("shouldersCm");
    expect(untouched).not.toHaveProperty("topSize");
  });

  it.each([
    ["inseamCm", INSEAM_CM_MIN - 1],
    ["inseamCm", INSEAM_CM_MAX + 1],
    ["inseamCm", 80.5],
    ["inseamCm", "80"],
    ["shouldersCm", SHOULDERS_CM_MIN - 1],
    ["shouldersCm", SHOULDERS_CM_MAX + 1],
    ["shouldersCm", 44.2],
    ["topSize", "XXXL"],
    ["topSize", "m"],
  ])("refuses %s = %j at its own path", (key, value) => {
    expect(
      issuePaths(UpdateTalentProfileInput.safeParse({ [key]: value })),
    ).toEqual([key]);
    expect(
      issuePaths(CreateTalentProfileInput.safeParse({ ...BASE, [key]: value })),
    ).toEqual([key]);
  });

  it("keeps the new view keys optional", () => {
    const shape = TalentPublicView.shape;
    for (const key of [
      "inseamCm",
      "shouldersCm",
      "topSize",
      "voiceSample",
    ] as const) {
      expect(shape[key].safeParse(undefined).success).toBe(true);
      expect(shape[key].safeParse(null).success).toBe(true);
    }
  });
});
