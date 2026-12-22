import type { TalentProfile } from "@prisma/client";

import {
  ageGroupRefusal,
  isGuardianManaged,
  minorReachable,
  minorReachableWhere,
  producerVerifiedNow,
  roleAudience,
  roleAudienceWhere,
  type MinorViewer,
} from "./minor-reach";

// =============================================================================
// UX phase B7: the minor rules, and each JS predicate against its SQL twin.
// The twin is evaluated here by a small matcher that knows exactly the filter
// shapes the twins use (OR, AND, equality, { not: null }).
// =============================================================================

const NOW = new Date("2026-12-21T12:00:00.000Z");

type Row = Record<string, unknown>;

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") {
      return (cond as Array<Record<string, unknown>>).some((w) =>
        matches(row, w),
      );
    }
    if (key === "AND") {
      return (cond as Array<Record<string, unknown>>).every((w) =>
        matches(row, w),
      );
    }
    if (cond !== null && typeof cond === "object" && "not" in cond) {
      // Only { not: null } is used; SQL `IS NOT NULL`.
      return row[key] !== null && row[key] !== undefined;
    }
    return row[key] === cond;
  });
}

type MinorRow = Pick<
  TalentProfile,
  "isMinor" | "guardianConsentStatus" | "guardianSetupAt"
>;

const ROWS: Record<string, MinorRow> = {
  adult: { isMinor: false, guardianConsentStatus: null, guardianSetupAt: null },
  legacyApproved: {
    isMinor: true,
    guardianConsentStatus: "APPROVED",
    guardianSetupAt: null,
  },
  legacyPending: {
    isMinor: true,
    guardianConsentStatus: "PENDING",
    guardianSetupAt: null,
  },
  childApproved: {
    isMinor: true,
    guardianConsentStatus: "APPROVED",
    guardianSetupAt: NOW,
  },
  childPending: {
    isMinor: true,
    guardianConsentStatus: "PENDING",
    guardianSetupAt: NOW,
  },
  childRejected: {
    isMinor: true,
    guardianConsentStatus: "REJECTED",
    guardianSetupAt: NOW,
  },
};

const VIEWERS: Record<string, MinorViewer> = {
  offAnyone: { switchOn: false, verifiedProducer: false },
  offVerified: { switchOn: false, verifiedProducer: true },
  onAnyone: { switchOn: true, verifiedProducer: false },
  onVerified: { switchOn: true, verifiedProducer: true },
};

function reachableNames(viewer: MinorViewer): string[] {
  return Object.entries(ROWS)
    .filter(([, row]) => minorReachable(row, viewer))
    .map(([name]) => name);
}

describe("UX phase B7: minorReachable", () => {
  it("switch off: today's rule — adults and approved legacy minors; no guardian-managed child", () => {
    expect(reachableNames(VIEWERS.offAnyone)).toEqual([
      "adult",
      "legacyApproved",
    ]);
    expect(reachableNames(VIEWERS.offVerified)).toEqual([
      "adult",
      "legacyApproved",
    ]);
  });

  it("switch on: a verified producer reaches approved guardian-managed children; nobody reaches legacy minors", () => {
    expect(reachableNames(VIEWERS.onVerified)).toEqual([
      "adult",
      "childApproved",
    ]);
    expect(reachableNames(VIEWERS.onAnyone)).toEqual(["adult"]);
  });

  it.each(Object.entries(VIEWERS))(
    "the SQL twin selects the same rows (%s)",
    (_name, viewer) => {
      const where = minorReachableWhere(viewer) as Record<string, unknown>;
      for (const row of Object.values(ROWS)) {
        expect(matches(row as Row, where)).toBe(minorReachable(row, viewer));
      }
    },
  );
});

describe("UX phase B7: isGuardianManaged", () => {
  it("is guardianSetupAt being set, and false for a row read without it", () => {
    expect(isGuardianManaged({ guardianSetupAt: NOW })).toBe(true);
    expect(isGuardianManaged({ guardianSetupAt: null })).toBe(false);
    expect(
      isGuardianManaged({} as Pick<TalentProfile, "guardianSetupAt">),
    ).toBe(false);
  });
});

describe("UX phase B7: producerVerifiedNow", () => {
  const later = new Date(NOW.getTime() + 60_000);
  const earlier = new Date(NOW.getTime() - 60_000);

  it("is the badge on and not past its expiry", () => {
    expect(
      producerVerifiedNow({ verified: true, verificationExpiresAt: null }, NOW),
    ).toBe(true);
    expect(
      producerVerifiedNow(
        { verified: true, verificationExpiresAt: later },
        NOW,
      ),
    ).toBe(true);
    expect(
      producerVerifiedNow(
        { verified: true, verificationExpiresAt: earlier },
        NOW,
      ),
    ).toBe(false);
    expect(
      producerVerifiedNow(
        { verified: false, verificationExpiresAt: null },
        NOW,
      ),
    ).toBe(false);
  });
});

describe("UX phase B7: roleAudienceWhere", () => {
  const roles = [
    { ageGroup: null },
    { ageGroup: "ADULT" },
    { ageGroup: "KID" },
  ] as const;

  it("switch on: a minor's feed lists KID roles only; everyone else's every other role, NULL included", () => {
    expect(roleAudience(true, true)).toBe("KID_ONLY");
    expect(roleAudience(true, false)).toBe("NO_KID");
    const kid = roleAudienceWhere("KID_ONLY") as Record<string, unknown>;
    const rest = roleAudienceWhere("NO_KID") as Record<string, unknown>;
    expect(roles.filter((r) => matches(r, kid))).toEqual([{ ageGroup: "KID" }]);
    expect(roles.filter((r) => matches(r, rest))).toEqual([
      { ageGroup: null },
      { ageGroup: "ADULT" },
    ]);
  });

  it("switch off: no filter, for minors and adults alike (as before)", () => {
    expect(roleAudience(false, true)).toBe("ALL");
    expect(roleAudience(false, false)).toBe("ALL");
    expect(roleAudienceWhere("ALL")).toEqual({});
  });
});

describe("UX phase B7: ageGroupRefusal", () => {
  const adult = {
    isMinor: false,
    dob: new Date("1995-01-01T00:00:00.000Z"),
    guardianSetupAt: null,
  };
  const child = {
    isMinor: true,
    dob: new Date("2016-01-01T00:00:00.000Z"),
    guardianSetupAt: NOW,
  };
  const legacy = {
    isMinor: true,
    dob: new Date("2012-01-01T00:00:00.000Z"),
    guardianSetupAt: null,
  };
  // An unflagged profile whose dob is under 18: a minor all the same.
  const youngByDob = {
    isMinor: false,
    dob: new Date("2010-06-01T00:00:00.000Z"),
    guardianSetupAt: null,
  };

  it("a KID role takes guardian-managed children only", () => {
    expect(ageGroupRefusal(child, { ageGroup: "KID" }, NOW)).toBeNull();
    expect(ageGroupRefusal(adult, { ageGroup: "KID" }, NOW)).toBe(
      "ROLE_FOR_MINORS",
    );
    expect(ageGroupRefusal(legacy, { ageGroup: "KID" }, NOW)).toBe(
      "ROLE_FOR_MINORS",
    );
  });

  it("any other role takes adults only, by the flag or the dob", () => {
    for (const ageGroup of [null, "ADULT"] as const) {
      expect(ageGroupRefusal(adult, { ageGroup }, NOW)).toBeNull();
      expect(ageGroupRefusal(child, { ageGroup }, NOW)).toBe("ROLE_FOR_ADULTS");
      expect(ageGroupRefusal(youngByDob, { ageGroup }, NOW)).toBe(
        "ROLE_FOR_ADULTS",
      );
    }
  });
});
