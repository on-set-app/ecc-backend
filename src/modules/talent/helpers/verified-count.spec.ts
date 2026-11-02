import { TRUST_LADDER_MAX } from "@shared";

import { buildVerifiedCount, type LadderTalent } from "./verified-count";

function talent(overrides: Partial<LadderTalent> = {}): LadderTalent {
  return {
    completeness: 0,
    isMinor: false,
    guardianConsentStatus: null,
    idVerifiedAt: null,
    ...overrides,
  };
}

describe("buildVerifiedCount", () => {
  it("always counts the email, because sign-in is email-code-gated", () => {
    // A profile is created from a session, and since 2026-11-02 the only
    // session a talent can get is by proving their email with a code. The
    // phone is no longer verified and never earns this slot.
    expect(buildVerifiedCount(talent({ isMinor: true }))).toBe(1);
  });

  it("counts completeness above the bar", () => {
    expect(
      buildVerifiedCount(talent({ isMinor: true, completeness: 90 })),
    ).toBe(2);
  });

  it("gives an adult the guardian-consent slot for free", () => {
    expect(buildVerifiedCount(talent())).toBe(2);
  });

  it("withholds the guardian slot from a minor without approved consent", () => {
    expect(
      buildVerifiedCount(
        talent({ isMinor: true, guardianConsentStatus: "PENDING" }),
      ),
    ).toBe(1);
  });

  it("grants the guardian slot to a minor with approved consent", () => {
    expect(
      buildVerifiedCount(
        talent({ isMinor: true, guardianConsentStatus: "APPROVED" }),
      ),
    ).toBe(2);
  });

  it("leaves the government-ID slot empty until a reviewer approved one", () => {
    // The whole reason this slot exists: an unearned trust slot is worse
    // than a missing one.
    expect(buildVerifiedCount(talent({ completeness: 90 }))).toBe(3);
  });

  it("fills all four slots for a complete, ID-verified adult", () => {
    expect(
      buildVerifiedCount(
        talent({
          completeness: 90,
          idVerifiedAt: new Date("2026-08-01T00:00:00Z"),
        }),
      ),
    ).toBe(TRUST_LADDER_MAX);
  });

  it("never exceeds the ladder maximum", () => {
    const maxed = buildVerifiedCount(
      talent({
        completeness: 100,
        isMinor: true,
        guardianConsentStatus: "APPROVED",
        idVerifiedAt: new Date(),
      }),
    );
    expect(maxed).toBeLessThanOrEqual(TRUST_LADDER_MAX);
  });
});
