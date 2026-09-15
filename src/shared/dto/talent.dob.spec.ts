import {
  CreateTalentProfileInput,
  UpdateTalentProfileInput,
  isAdultDob,
} from "./talent";

// Q1.9 (QA F-04 / F-08): adult-only at the boundary; dob is immutable.
const yearsAgo = (years: number): string => {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString();
};

const BASE = {
  displayName: "Salma",
  gender: "FEMALE",
  governorate: "Cairo",
  categories: ["ACTOR"],
} as const;

describe("isAdultDob", () => {
  it("accepts 18 and older", () => {
    expect(isAdultDob(yearsAgo(18))).toBe(true);
    expect(isAdultDob(yearsAgo(45))).toBe(true);
  });
  it("rejects minors, future dates and impossible ages", () => {
    expect(isAdultDob(yearsAgo(12))).toBe(false);
    expect(isAdultDob(yearsAgo(-1))).toBe(false);
    expect(isAdultDob(yearsAgo(130))).toBe(false);
    expect(isAdultDob("not-a-date")).toBe(false);
  });
});

describe("CreateTalentProfileInput.dob", () => {
  it("accepts an adult", () => {
    expect(
      CreateTalentProfileInput.safeParse({ ...BASE, dob: yearsAgo(25) })
        .success,
    ).toBe(true);
  });
  it("refuses a minor", () => {
    const r = CreateTalentProfileInput.safeParse({
      ...BASE,
      dob: yearsAgo(12),
    });
    expect(r.success).toBe(false);
    expect(r.success ? [] : r.error.issues.map((i) => i.path[0])).toContain(
      "dob",
    );
  });
});

describe("UpdateTalentProfileInput.dob", () => {
  it("refuses any dob on a patch instead of silently dropping it", () => {
    const r = UpdateTalentProfileInput.safeParse({ dob: yearsAgo(30) });
    expect(r.success).toBe(false);
  });
  it("accepts a patch without dob", () => {
    expect(UpdateTalentProfileInput.safeParse({ bio: "hi" }).success).toBe(
      true,
    );
  });
});
