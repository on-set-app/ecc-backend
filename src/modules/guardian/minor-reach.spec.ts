import type { TalentProfile } from "@prisma/client";

import {
  ageGroupRefusal,
  isGuardianManaged,
  isKidRole,
  minorReachable,
  minorReachableWhere,
  producerVerifiedNow,
  producerVerifiedNowWhere,
  roleAudience,
  roleAudienceWhere,
  type MinorViewer,
} from "./minor-reach";

// =============================================================================
// UX phase B7: the minor rules, and each JS predicate against its SQL twin.
// The twin is evaluated here by a small matcher that knows exactly the filter
// shapes the twins use (OR, AND, equality, { not: null }, lte / gt, which
// like SQL are never true on NULL, and a nested relation filter).
// =============================================================================

const NOW = new Date("2026-12-21T12:00:00.000Z");

type Row = Record<string, unknown>;

function compares(value: unknown, cond: Record<string, unknown>): boolean {
  if (value === null || value === undefined) return false;
  return Object.entries(cond).every(([op, bound]) => {
    const v = value as number | Date;
    const b = bound as number | Date;
    if (op === "lte") return v <= b;
    if (op === "gt") return v > b;
    throw new Error(`matcher: unknown operator ${op}`);
  });
}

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
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      if ("not" in cond) {
        // Only { not: null } is used; SQL `IS NOT NULL`.
        return row[key] !== null && row[key] !== undefined;
      }
      if ("lte" in cond || "gt" in cond) {
        return compares(row[key], cond as Record<string, unknown>);
      }
      // A relation: its own filter on the related row.
      return matches(row[key] as Row, cond as Record<string, unknown>);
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
  // UX phase B7 (review): a KID role's ages must meet the KID rule, and a
  // minor's feed also needs the project's owner verified now.
  const LIVE = { verified: true, verificationExpiresAt: null };
  const LAPSED = {
    verified: true,
    verificationExpiresAt: new Date(NOW.getTime() - 60_000),
  };
  const RENEWED = {
    verified: true,
    verificationExpiresAt: new Date(NOW.getTime() + 60_000),
  };
  const NEVER = { verified: false, verificationExpiresAt: null };
  const role = (
    ageGroup: "ADULT" | "KID" | null,
    ageMin: number | null,
    ageMax: number | null,
    owner: Record<string, unknown> = LIVE,
  ) => ({ ageGroup, ageMin, ageMax, project: { producer: owner } });
  const ROLE_ROWS = {
    adultNull: role(null, 25, 40),
    adult: role("ADULT", null, null),
    kid: role("KID", 8, 12),
    kidNoMin: role("KID", null, 17),
    kidRenewedOwner: role("KID", 6, 9, RENEWED),
    kidLapsedOwner: role("KID", 6, 9, LAPSED),
    kidUnverifiedOwner: role("KID", 6, 9, NEVER),
    legacyKidNoAges: role("KID", null, null),
    legacyKidNoMax: role("KID", 8, null),
    legacyKidAdult: role("KID", 20, 30),
    legacyKidMixed: role("KID", 10, 25),
    legacyKidOver: role("KID", 18, null),
  };
  const selected = (where: Record<string, unknown>): string[] =>
    Object.entries(ROLE_ROWS)
      .filter(([, row]) => matches(row as Row, where))
      .map(([name]) => name);

  it("switch on: a minor's feed lists KID roles whose owner is verified now; everyone else's every other role, NULL and legacy KID roles included", () => {
    expect(roleAudience(true, true)).toBe("KID_ONLY");
    expect(roleAudience(true, false)).toBe("NO_KID");
    const kid = roleAudienceWhere("KID_ONLY", NOW) as Record<string, unknown>;
    const rest = roleAudienceWhere("NO_KID", NOW) as Record<string, unknown>;
    expect(selected(kid)).toEqual(["kid", "kidNoMin", "kidRenewedOwner"]);
    expect(selected(rest)).toEqual([
      "adultNull",
      "adult",
      "legacyKidNoAges",
      "legacyKidNoMax",
      "legacyKidAdult",
      "legacyKidMixed",
      "legacyKidOver",
    ]);
  });

  it("the SQL twins agree with isKidRole and producerVerifiedNow", () => {
    const kid = roleAudienceWhere("KID_ONLY", NOW) as Record<string, unknown>;
    const rest = roleAudienceWhere("NO_KID", NOW) as Record<string, unknown>;
    for (const row of Object.values(ROLE_ROWS)) {
      const kidRole = isKidRole(row);
      expect(matches(row as Row, rest)).toBe(!kidRole);
      expect(matches(row as Row, kid)).toBe(
        kidRole &&
          producerVerifiedNow(
            row.project.producer as Parameters<typeof producerVerifiedNow>[0],
            NOW,
          ),
      );
    }
    for (const owner of [LIVE, LAPSED, RENEWED, NEVER]) {
      expect(matches(owner as Row, producerVerifiedNowWhere(NOW) as Row)).toBe(
        producerVerifiedNow(owner, NOW),
      );
    }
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

  const KID = { ageGroup: "KID", ageMin: 8, ageMax: 12 } as const;

  it("a KID role takes guardian-managed children only", () => {
    expect(ageGroupRefusal(child, KID, NOW)).toBeNull();
    expect(ageGroupRefusal(adult, KID, NOW)).toBe("ROLE_FOR_MINORS");
    expect(ageGroupRefusal(legacy, KID, NOW)).toBe("ROLE_FOR_MINORS");
  });

  it("any other role takes adults only, by the flag or the dob", () => {
    for (const ageGroup of [null, "ADULT"] as const) {
      const other = { ageGroup, ageMin: null, ageMax: null };
      expect(ageGroupRefusal(adult, other, NOW)).toBeNull();
      expect(ageGroupRefusal(child, other, NOW)).toBe("ROLE_FOR_ADULTS");
      expect(ageGroupRefusal(youngByDob, other, NOW)).toBe("ROLE_FOR_ADULTS");
    }
  });

  // B7 review, finding 2: a KID row whose ages break the KID rule is a
  // legacy KID role, read as with the switch off: adults only.
  it.each([
    ["no ages", null, null],
    ["no upper age", 8, null],
    ["an adult range", 20, 30],
    ["a mixed range", 10, 25],
  ])("a legacy KID role (%s) takes adults, not children", (_l, min, max) => {
    const legacyKid = { ageGroup: "KID", ageMin: min, ageMax: max };
    expect(isKidRole(legacyKid)).toBe(false);
    expect(ageGroupRefusal(adult, legacyKid, NOW)).toBeNull();
    expect(ageGroupRefusal(child, legacyKid, NOW)).toBe("ROLE_FOR_ADULTS");
    expect(ageGroupRefusal(legacy, legacyKid, NOW)).toBe("ROLE_FOR_ADULTS");
  });

  it("isKidRole: ageGroup KID with an upper age and both bounds at most 17", () => {
    expect(isKidRole(KID)).toBe(true);
    expect(isKidRole({ ageGroup: "KID", ageMin: null, ageMax: 17 })).toBe(true);
    expect(isKidRole({ ageGroup: "KID", ageMin: 8, ageMax: 18 })).toBe(false);
    expect(isKidRole({ ageGroup: "ADULT", ageMin: 8, ageMax: 12 })).toBe(false);
    expect(isKidRole({ ageGroup: null, ageMin: 8, ageMax: 12 })).toBe(false);
  });
});
