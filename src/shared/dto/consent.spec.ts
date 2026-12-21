import {
  CONSENT_KINDS_BY_ACTION,
  CONSENT_TICK_VERSIONS,
  CONSENTS_PER_REQUEST_MAX,
  ConsentActionValues,
  currentConsentVersion,
  isKnownConsentVersion,
} from "../constants/consents";
import { ConsentTickKindValues, type ConsentTickKind } from "../enums";

import { CreateApplicationInput } from "./application";
import { IssueBookingInput } from "./booking";
import { actionConsentsInput } from "./consent";
import { SubmitProjectInput } from "./project";
import { CreateReportInput } from "./report";

// =============================================================================
// UX phase B5 — the `consents` list on apply, submit, send offer and report.
// The coded answers (CONSENT_KIND_NOT_ALLOWED, CONSENT_VERSION_UNKNOWN) ride
// the first issue's params.appCode, which the validation pipe turns into the
// response code (zod-validation.pipe.spec.ts covers that hop).
// =============================================================================

type Issue = {
  code: string;
  params?: { appCode?: string };
  path: (string | number)[];
};

function firstIssue(
  schema: {
    safeParse: (v: unknown) => {
      success: boolean;
      error?: { issues: Issue[] };
    };
  },
  value: unknown,
): Issue {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  return result.error!.issues[0];
}

const V = "2026-12-21";

describe("tick registry (constants/consents)", () => {
  it("lists at least one version for every tick kind, current last", () => {
    for (const kind of ConsentTickKindValues) {
      const versions = CONSENT_TICK_VERSIONS[kind];
      expect(versions.length).toBeGreaterThan(0);
      expect(currentConsentVersion(kind)).toBe(versions[versions.length - 1]);
      expect(isKnownConsentVersion(kind, currentConsentVersion(kind))).toBe(
        true,
      );
    }
  });

  it("allows each action-bound kind on exactly one action", () => {
    const owners = new Map<ConsentTickKind, string[]>();
    for (const action of ConsentActionValues) {
      for (const kind of CONSENT_KINDS_BY_ACTION[action]) {
        owners.set(kind, [...(owners.get(kind) ?? []), action]);
      }
    }
    for (const [, actions] of owners) expect(actions).toHaveLength(1);
    // UX phase B4: the plan confirmation belongs to the plan change.
    expect(owners.get("PLAN_CONFIRMATION")).toEqual(["PLAN_CHANGE"]);
  });

  it("does not know a version a kind never had", () => {
    expect(isKnownConsentVersion("APPLY_SHARE_PROFILE", "1999-01-01")).toBe(
      false,
    );
  });
});

describe("actionConsentsInput", () => {
  const apply = actionConsentsInput("APPLY");

  it("accepts the action's kinds at a known version and types them", () => {
    const parsed = apply.parse([
      { kind: "APPLY_AVAILABLE_FOR_DATES", version: V },
      { kind: " APPLY_SHARE_PROFILE ", version: ` ${V} ` },
    ]);
    expect(parsed).toEqual([
      { kind: "APPLY_AVAILABLE_FOR_DATES", version: V },
      { kind: "APPLY_SHARE_PROFILE", version: V },
    ]);
  });

  it("accepts an empty list", () => {
    expect(apply.parse([])).toEqual([]);
  });

  it.each([
    ["an unknown kind", "SOMETHING_ELSE"],
    ["a legal document", "TERMS"],
    ["another action's tick", "REPORT_GOOD_FAITH"],
    ["the plan tick", "PLAN_CONFIRMATION"],
  ])("refuses %s with CONSENT_KIND_NOT_ALLOWED", (_label, kind) => {
    const issue = firstIssue(apply, [
      { kind: "APPLY_SHARE_PROFILE", version: V },
      { kind, version: V },
    ]);
    expect(issue.params?.appCode).toBe("CONSENT_KIND_NOT_ALLOWED");
    expect(issue.path).toEqual([1, "kind"]);
  });

  it("refuses a version the kind never had with CONSENT_VERSION_UNKNOWN", () => {
    const issue = firstIssue(apply, [
      { kind: "APPLY_SHARE_PROFILE", version: "2020-01-01" },
    ]);
    expect(issue.params?.appCode).toBe("CONSENT_VERSION_UNKNOWN");
    expect(issue.path).toEqual([0, "version"]);
  });

  it("refuses the same kind twice as VALIDATION_FAILED on the repeat's kind", () => {
    const issue = firstIssue(apply, [
      { kind: "APPLY_SHARE_PROFILE", version: V },
      { kind: "APPLY_SHARE_PROFILE", version: V },
    ]);
    // Coded, so the 400 carries params.field = consents.1.kind.
    expect(issue.params?.appCode).toBe("VALIDATION_FAILED");
    expect(issue.path).toEqual([1, "kind"]);
  });

  it.each([
    ["not an array", { kind: "APPLY_SHARE_PROFILE", version: V }],
    ["an item without a version", [{ kind: "APPLY_SHARE_PROFILE" }]],
    ["an empty kind", [{ kind: "  ", version: V }]],
    ["an over-long kind", [{ kind: "K".repeat(65), version: V }]],
    [
      "an over-long version",
      [{ kind: "APPLY_SHARE_PROFILE", version: "9".repeat(41) }],
    ],
    ["a number for a version", [{ kind: "APPLY_SHARE_PROFILE", version: 1 }]],
    [
      "more items than the cap",
      Array.from({ length: CONSENTS_PER_REQUEST_MAX + 1 }, () => ({
        kind: "APPLY_SHARE_PROFILE",
        version: V,
      })),
    ],
  ])("refuses %s as a plain validation error", (_label, value) => {
    const issue = firstIssue(apply, value);
    expect(issue.params?.appCode).toBeUndefined();
  });
});

describe("the four action inputs", () => {
  it("keep accepting a body without consents (old builds)", () => {
    expect(CreateApplicationInput.parse({}).consents).toBeUndefined();
    expect(IssueBookingInput.parse({}).consents).toBeUndefined();
    expect(
      CreateReportInput.parse({
        subjectType: "PROJECT",
        subjectId: "p1",
        reason: "SPAM",
      }).consents,
    ).toBeUndefined();
    expect(SubmitProjectInput.parse({})).toEqual({});
  });

  it("lets submit take no body at all", () => {
    expect(SubmitProjectInput.parse(undefined)).toEqual({});
  });

  it.each([
    [
      "apply",
      CreateApplicationInput,
      {},
      ["APPLY_AVAILABLE_FOR_DATES", "APPLY_SHARE_PROFILE"],
    ],
    ["submit", SubmitProjectInput, {}, ["PROJECT_LEGITIMATE_CASTING"]],
    ["send offer", IssueBookingInput, {}, ["OFFER_NO_PAYMENTS_OR_CONTRACTS"]],
    [
      "report",
      CreateReportInput,
      { subjectType: "PROJECT", subjectId: "p1", reason: "SPAM" },
      ["REPORT_GOOD_FAITH"],
    ],
  ] as const)(
    "%s takes exactly its own ticks",
    (_label, schema, base, own: readonly string[]) => {
      const consents = own.map((kind) => ({ kind, version: V }));
      expect(schema.parse({ ...base, consents }).consents).toEqual(consents);
      for (const kind of ConsentTickKindValues) {
        if (own.includes(kind)) continue;
        const issue = firstIssue(schema, {
          ...base,
          consents: [{ kind, version: V }],
        });
        expect(issue.params?.appCode).toBe("CONSENT_KIND_NOT_ALLOWED");
        expect(issue.path).toEqual(["consents", 0, "kind"]);
      }
    },
  );
});
