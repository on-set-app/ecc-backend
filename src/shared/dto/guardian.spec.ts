import { currentConsentVersion } from "../constants/consents";
import { ErrorCodes } from "../errors/codes";

import {
  GuardianSetupInput,
  KID_ROLE_AGE_MAX,
  RoleAgeFieldsInput,
  isChildDob,
  kidRoleAgeIssue,
} from "./guardian";

// =============================================================================
// UX phase B7: the guardian setup body and the age rules for KID roles.
// The coded answers ride the first issue's params.appCode, which the
// validation pipe turns into the response code.
// =============================================================================

type Issue = {
  params?: { appCode?: string };
  path: (string | number)[];
};

function issues(value: unknown): Issue[] {
  const result = GuardianSetupInput.safeParse(value);
  expect(result.success).toBe(false);
  return result.success ? [] : (result.error.issues as Issue[]);
}

/** A date of birth `years` years and `days` days before now. */
function bornAgo(years: number, days = 0): string {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString();
}

const TICK = {
  kind: "GUARDIAN_CONSENT",
  version: currentConsentVersion("GUARDIAN_CONSENT"),
};

const VALID = {
  guardianName: "Guardian Example",
  displayName: "Child Example",
  dob: bornAgo(9),
  gender: "FEMALE",
  governorate: "Cairo",
  consents: [TICK],
};

describe("UX phase B7: isChildDob", () => {
  const now = new Date("2026-12-21T12:00:00.000Z");

  it("is under 18 and not in the future", () => {
    expect(isChildDob("2016-03-01T00:00:00.000Z", now)).toBe(true);
    expect(isChildDob("2026-12-21T00:00:00.000Z", now)).toBe(true);
    expect(isChildDob("2027-01-01T00:00:00.000Z", now)).toBe(false);
    expect(isChildDob("not a date", now)).toBe(false);
  });

  it("an 18th birthday today is not a child", () => {
    expect(isChildDob("2008-12-21T12:00:00.000Z", now)).toBe(false);
    expect(isChildDob("2008-12-22T00:00:00.000Z", now)).toBe(true);
  });
});

describe("UX phase B7: GuardianSetupInput", () => {
  it("accepts a child's basics with the guardian tick", () => {
    const parsed = GuardianSetupInput.parse(VALID);
    expect(parsed.consents).toEqual([TICK]);
    expect(parsed.guardianName).toBe("Guardian Example");
  });

  it("an adult's date of birth is GUARDIAN_CHILD_AGE_INVALID on dob", () => {
    const [issue] = issues({ ...VALID, dob: bornAgo(18) });
    expect(issue.path).toEqual(["dob"]);
    expect(issue.params?.appCode).toBe(ErrorCodes.GUARDIAN_CHILD_AGE_INVALID);
  });

  it("a date of birth in the future is GUARDIAN_CHILD_AGE_INVALID", () => {
    const future = new Date(Date.now() + 86_400_000 * 3).toISOString();
    const [issue] = issues({ ...VALID, dob: future });
    expect(issue.params?.appCode).toBe(ErrorCodes.GUARDIAN_CHILD_AGE_INVALID);
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["empty", []],
  ])("consents %s is CONSENT_REQUIRED", (_label, consents) => {
    const [issue] = issues({ ...VALID, consents });
    expect(issue.path).toEqual(["consents"]);
    expect(issue.params?.appCode).toBe(ErrorCodes.CONSENT_REQUIRED);
  });

  it("a tick of another action is CONSENT_KIND_NOT_ALLOWED", () => {
    const [issue] = issues({
      ...VALID,
      consents: [
        TICK,
        {
          kind: "APPLY_SHARE_PROFILE",
          version: currentConsentVersion("APPLY_SHARE_PROFILE"),
        },
      ],
    });
    expect(issue.params?.appCode).toBe(ErrorCodes.CONSENT_KIND_NOT_ALLOWED);
  });

  it("an unknown version of the tick is CONSENT_VERSION_UNKNOWN", () => {
    const [issue] = issues({
      ...VALID,
      consents: [{ kind: "GUARDIAN_CONSENT", version: "1999-01-01" }],
    });
    expect(issue.params?.appCode).toBe(ErrorCodes.CONSENT_VERSION_UNKNOWN);
  });

  it.each(["guardianName", "displayName", "dob", "gender", "governorate"])(
    "%s is required",
    (field) => {
      const body: Record<string, unknown> = { ...VALID };
      delete body[field];
      expect(issues(body).some((i) => i.path[0] === field)).toBe(true);
    },
  );

  it("a display name with markup is refused", () => {
    expect(
      issues({ ...VALID, displayName: "<b>Child</b>" }).some(
        (i) => i.path[0] === "displayName",
      ),
    ).toBe(true);
  });
});

describe("UX phase B7: kidRoleAgeIssue", () => {
  it("needs an upper age, both bounds under 18", () => {
    expect(KID_ROLE_AGE_MAX).toBe(17);
    expect(kidRoleAgeIssue({ ageMin: 8, ageMax: 12 })).toBeNull();
    expect(kidRoleAgeIssue({ ageMin: null, ageMax: 17 })).toBeNull();
    expect(kidRoleAgeIssue({ ageMin: 8, ageMax: null })).toBe("ageMax");
    expect(kidRoleAgeIssue({ ageMin: null, ageMax: null })).toBe("ageMax");
    expect(kidRoleAgeIssue({ ageMin: 10, ageMax: 18 })).toBe("ageMax");
    expect(kidRoleAgeIssue({ ageMin: 18, ageMax: 17 })).toBe("ageMin");
  });
});

describe("UX phase B7: RoleAgeFieldsInput", () => {
  it("takes KID, null and absent fields as given", () => {
    expect(
      RoleAgeFieldsInput.parse({ ageGroup: "KID", ageMin: 6, ageMax: 9 }),
    ).toEqual({ ageGroup: "KID", ageMin: 6, ageMax: 9 });
    expect(RoleAgeFieldsInput.parse({})).toEqual({});
    expect(RoleAgeFieldsInput.parse({ ageGroup: null, ageMax: null })).toEqual({
      ageGroup: null,
      ageMax: null,
    });
  });

  it("refuses min above max, a fraction, and an unknown group", () => {
    const minAboveMax = RoleAgeFieldsInput.safeParse({ ageMin: 12, ageMax: 9 });
    expect(minAboveMax.success).toBe(false);
    expect(minAboveMax.error?.issues[0].path).toEqual(["ageMax"]);
    expect(RoleAgeFieldsInput.safeParse({ ageMin: 6.5 }).success).toBe(false);
    expect(RoleAgeFieldsInput.safeParse({ ageGroup: "TEEN" }).success).toBe(
      false,
    );
  });
});
