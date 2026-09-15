import { ageBucketOf, ageFromDob, isMinor } from "./age";

describe("age helpers", () => {
  const now = new Date("2026-04-18T00:00:00Z");

  it("computes age from DOB", () => {
    expect(ageFromDob(new Date("2000-04-18"), now)).toBe(26);
    expect(ageFromDob(new Date("2000-04-19"), now)).toBe(25);
    expect(ageFromDob(new Date("2010-01-01"), now)).toBe(16);
  });

  it.each([
    [17, "under_18"],
    [18, "18-24"],
    [24, "18-24"],
    [25, "25-34"],
    [44, "35-44"],
    [55, "55+"],
  ])("buckets age %d → %s", (age, bucket) => {
    expect(ageBucketOf(age)).toBe(bucket);
  });

  it("detects minors", () => {
    expect(isMinor(new Date("2010-01-01"), now)).toBe(true);
    expect(isMinor(new Date("2000-01-01"), now)).toBe(false);
  });
});
