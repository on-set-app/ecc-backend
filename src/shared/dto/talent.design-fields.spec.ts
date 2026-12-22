import {
  CreateTalentProfileInput,
  ExternalCreditInput,
  TalentPublicView,
  UpdateTalentProfileInput,
} from "./talent";

// Design profile fields (docs/ux-phase/B9-design-profile-fields.md).
describe("design profile fields on the talent profile write", () => {
  it("takes every field, upper-cases the nationality and dedupes lists", () => {
    const parsed = UpdateTalentProfileInput.parse({
      nationality: " eg ",
      facialHair: "STUBBLE",
      remoteWork: false,
      workSchedule: "WEEKENDS",
      actingExperience: "ADVANCED",
      commercialExperience: "INTERMEDIATE",
      modelingExperience: "BEGINNER",
      specializations: ["THEATRE", "THEATRE", "PRESENTING"],
      actingGenres: ["DRAMA", "DRAMA"],
      rolePreferences: ["BACKGROUND"],
      modelingPreferences: ["EDITORIAL", "LOOKBOOK"],
      onCameraSpeaking: true,
      preferredIndustries: ["HOSPITALITY"],
      contentTypes: ["LIVE", "UGC", "LIVE"],
    });
    expect(parsed).toMatchObject({
      nationality: "EG",
      specializations: ["THEATRE", "PRESENTING"],
      actingGenres: ["DRAMA"],
      contentTypes: ["LIVE", "UGC"],
    });
  });

  it("leaves absent fields absent, so an older build's save changes nothing", () => {
    const parsed = UpdateTalentProfileInput.parse({ bio: "Hi" });
    for (const key of [
      "nationality",
      "facialHair",
      "remoteWork",
      "workSchedule",
      "actingExperience",
      "specializations",
      "actingGenres",
      "rolePreferences",
      "modelingPreferences",
      "onCameraSpeaking",
      "preferredIndustries",
      "contentTypes",
    ]) {
      expect(parsed).not.toHaveProperty(key);
    }
  });

  it("takes null to erase", () => {
    const parsed = UpdateTalentProfileInput.parse({
      nationality: null,
      facialHair: null,
      actingGenres: null,
    });
    expect(parsed).toMatchObject({
      nationality: null,
      facialHair: null,
      actingGenres: null,
    });
  });

  it.each([
    ["nationality", "XX"],
    ["nationality", "Egypt"],
    ["facialHair", "BEARD"],
    ["workSchedule", "NIGHTS"],
    ["actingExperience", "EXPERT"],
    ["specializations", ["VOICE_OVER"]],
    ["actingGenres", ["MUSICAL"]],
    ["rolePreferences", ["EXTRA"]],
    ["preferredIndustries", ["AUTOMOTIVE"]],
    ["contentTypes", ["PODCAST"]],
    ["remoteWork", "yes"],
  ])("refuses %s = %j", (key, value) => {
    expect(UpdateTalentProfileInput.safeParse({ [key]: value }).success).toBe(
      false,
    );
  });

  it("does not require any of them on create", () => {
    const parsed = CreateTalentProfileInput.safeParse({
      displayName: "Sara Adel",
      dob: "1996-01-01T00:00:00.000Z",
      gender: "FEMALE",
      governorate: "Cairo",
      categories: ["ACTOR"],
    });
    expect(parsed.success).toBe(true);
  });
});

describe("design profile fields on an external credit", () => {
  it("takes a project type key and a billing, both optional", () => {
    expect(
      ExternalCreditInput.parse({
        title: "The Silent Room",
        projectTypeKey: "short_film",
        billing: "SUPPORTING",
      }),
    ).toMatchObject({ projectTypeKey: "short_film", billing: "SUPPORTING" });
    expect(ExternalCreditInput.safeParse({ title: "Ad" }).success).toBe(true);
    expect(
      ExternalCreditInput.safeParse({ title: "Ad", billing: "STAR" }).success,
    ).toBe(false);
  });
});

describe("design profile fields on the view", () => {
  it("parses a view without them (an older API)", () => {
    const shape = TalentPublicView.shape;
    for (const key of [
      "nationality",
      "facialHair",
      "specializations",
      "contentTypes",
    ] as const) {
      expect(shape[key].safeParse(undefined).success).toBe(true);
    }
  });
});
