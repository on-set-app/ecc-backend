import { CreateTalentProfileInput, UpdateTalentProfileInput } from "./talent";

// =============================================================================
// PATCH /v1/talents/me: null erases heightCm, weightKg and bio; a missing key
// keeps the stored value (older builds send only what they changed).
// =============================================================================

describe("clearing height, weight and bio on a profile write", () => {
  it("accepts null for heightCm, weightKg and bio", () => {
    const parsed = UpdateTalentProfileInput.parse({
      heightCm: null,
      weightKg: null,
      bio: null,
    });
    expect(parsed).toEqual({ heightCm: null, weightKg: null, bio: null });
  });

  it("keeps a missing key missing, so it means no change", () => {
    const parsed = UpdateTalentProfileInput.parse({ displayName: "Salma" });
    expect("heightCm" in parsed).toBe(false);
    expect("weightKg" in parsed).toBe(false);
    expect("bio" in parsed).toBe(false);
  });

  it("still checks a value's range", () => {
    for (const body of [
      { heightCm: 99 },
      { heightCm: 231 },
      { weightKg: 29 },
      { weightKg: 201 },
      { heightCm: 170.5 },
    ]) {
      expect(UpdateTalentProfileInput.safeParse(body).success).toBe(false);
    }
    expect(
      UpdateTalentProfileInput.parse({ heightCm: 100, weightKg: 200 }),
    ).toEqual({ heightCm: 100, weightKg: 200 });
  });

  it("refuses an empty string or zero as a way to clear", () => {
    expect(UpdateTalentProfileInput.safeParse({ heightCm: "" }).success).toBe(
      false,
    );
    expect(UpdateTalentProfileInput.safeParse({ weightKg: 0 }).success).toBe(
      false,
    );
  });

  it("lets a new profile leave height and weight empty either way", () => {
    const base = {
      displayName: "Salma",
      gender: "FEMALE",
      dob: "1998-03-01T00:00:00.000Z",
      governorate: "Cairo",
      categories: ["ACTOR"],
    } as const;
    expect(CreateTalentProfileInput.safeParse(base).success).toBe(true);
    expect(
      CreateTalentProfileInput.safeParse({
        ...base,
        heightCm: null,
        weightKg: null,
      }).success,
    ).toBe(true);
  });
});
