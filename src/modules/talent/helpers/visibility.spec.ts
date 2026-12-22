import type { PolicyProfile } from "../../verification/producer-verification.policy";

import {
  isListedFor,
  isVerifiedProducer,
  listedVisibilities,
} from "./visibility";

// UX phase B3a: who a talent is listed for, and which producer counts as
// verified for it (a live verification, the badge rule).
const NOW = new Date("2026-12-21T10:00:00.000Z");

function producer(overrides: Partial<PolicyProfile> = {}): PolicyProfile {
  return {
    entityType: "COMPANY",
    verified: true,
    verifiedAt: new Date("2026-06-01T00:00:00.000Z"),
    verificationExpiresAt: new Date("2027-06-01T00:00:00.000Z"),
    verifiedEntityType: "COMPANY",
    ...overrides,
  };
}

describe("isVerifiedProducer", () => {
  it("counts a live verification, dated or not", () => {
    expect(isVerifiedProducer(producer(), NOW)).toBe(true);
    expect(
      isVerifiedProducer(producer({ verificationExpiresAt: null }), NOW),
    ).toBe(true);
  });

  it("does not count a lapsed verification or none at all", () => {
    expect(
      isVerifiedProducer(
        producer({ verificationExpiresAt: new Date("2026-12-21T09:59:59Z") }),
        NOW,
      ),
    ).toBe(false);
    expect(
      isVerifiedProducer(
        producer({ verified: false, verificationExpiresAt: null }),
        NOW,
      ),
    ).toBe(false);
  });
});

describe("listedVisibilities / isListedFor", () => {
  it("lists PUBLIC talent for every producer", () => {
    expect(listedVisibilities(false)).toEqual(["PUBLIC"]);
    expect(isListedFor("PUBLIC", false)).toBe(true);
    expect(isListedFor("PUBLIC", true)).toBe(true);
  });

  it("lists VERIFIED_PRODUCERS talent for a verified producer only", () => {
    expect(listedVisibilities(true)).toEqual(["PUBLIC", "VERIFIED_PRODUCERS"]);
    expect(isListedFor("VERIFIED_PRODUCERS", true)).toBe(true);
    expect(isListedFor("VERIFIED_PRODUCERS", false)).toBe(false);
  });

  it("never lists HIDDEN or a legacy APPLICATIONS_ONLY talent", () => {
    for (const verified of [true, false]) {
      expect(isListedFor("HIDDEN", verified)).toBe(false);
      expect(isListedFor("APPLICATIONS_ONLY", verified)).toBe(false);
    }
  });
});
