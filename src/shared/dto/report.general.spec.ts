import { ErrorCodes } from "../errors/codes";

import {
  CreateReportInput,
  GENERAL_REPORT_NOTES_MIN,
  GeneralReportReasonValues,
  REPORT_NOTES_MAX,
  ReportReasonValues,
} from "./report";

// =============================================================================
// UX phase B8 — CreateReportInput is a union on subjectType: the four targeted
// types keep exactly the old contract; GENERAL has no subjectId, five reasons,
// required notes and a required good-faith tick.
// =============================================================================

const TICK = [{ kind: "REPORT_GOOD_FAITH", version: "2026-12-21" }];
const NOTES = "Someone called me about a fake audition.";
const general = (over: Record<string, unknown> = {}) => ({
  subjectType: "GENERAL",
  reason: "SUSPICIOUS_CASTING",
  notes: NOTES,
  consents: TICK,
  ...over,
});

type Issue = {
  path: (string | number)[];
  params?: { appCode?: string };
};
function issues(value: unknown): Issue[] {
  const result = CreateReportInput.safeParse(value);
  expect(result.success).toBe(false);
  return result.error!.issues as Issue[];
}

describe("CreateReportInput — targeted (shipped builds)", () => {
  it("parses an old build's report unchanged, tick optional", () => {
    const body = {
      subjectType: "PROJECT",
      subjectId: "p1",
      reason: "SPAM",
      notes: "spam",
    };
    expect(CreateReportInput.parse(body)).toEqual(body);
  });

  it("still requires a subjectId", () => {
    expect(issues({ subjectType: "PROJECT", reason: "SPAM" })[0].path).toEqual([
      "subjectId",
    ]);
  });

  it("refuses the two new reasons: they are GENERAL's only", () => {
    for (const reason of ["SUSPICIOUS_CASTING", "PRIVACY_CONCERN"]) {
      expect(
        CreateReportInput.safeParse({
          subjectType: "TALENT_PROFILE",
          subjectId: "t1",
          reason,
        }).success,
      ).toBe(false);
    }
  });

  it("strips invisible and bidi characters from notes; only those reads as blank", () => {
    const parsed = CreateReportInput.parse({
      subjectType: "PROJECT",
      subjectId: "p1",
      reason: "SPAM",
      notes: "call 010\u200B1234\u200B5678 \u202Enow",
    });
    expect(parsed.notes).toBe("call 01012345678 now");
    expect(
      CreateReportInput.parse({
        subjectType: "PROJECT",
        subjectId: "p1",
        reason: "SPAM",
        notes: "\u200B\u200B",
      }).notes,
    ).toBe("");
  });
});

describe("CreateReportInput — GENERAL", () => {
  it("accepts the five reasons with notes and the tick", () => {
    for (const reason of GeneralReportReasonValues) {
      const parsed = CreateReportInput.parse(general({ reason }));
      expect(parsed).toMatchObject({ subjectType: "GENERAL", reason });
      expect("subjectId" in parsed && parsed.subjectId).toBeFalsy();
    }
  });

  it("refuses every other reason", () => {
    const others = ReportReasonValues.filter(
      (r) => !(GeneralReportReasonValues as readonly string[]).includes(r),
    );
    expect(others.length).toBeGreaterThan(0);
    for (const reason of others) {
      expect(issues(general({ reason }))[0].path).toEqual(["reason"]);
    }
  });

  it("refuses a subjectId, even null", () => {
    for (const subjectId of ["p1", null, ""]) {
      expect(issues(general({ subjectId }))[0].path).toEqual(["subjectId"]);
    }
  });

  it("requires notes of 10 to 1000 characters, trimmed", () => {
    expect(issues(general({ notes: undefined }))[0].path).toEqual(["notes"]);
    expect(
      issues(
        general({ notes: ` ${"x".repeat(GENERAL_REPORT_NOTES_MIN - 1)} ` }),
      )[0].path,
    ).toEqual(["notes"]);
    expect(
      issues(general({ notes: "x".repeat(REPORT_NOTES_MAX + 1) }))[0].path,
    ).toEqual(["notes"]);
    expect(
      CreateReportInput.parse(general({ notes: `  ${NOTES}  ` })).notes,
    ).toBe(NOTES);
  });

  it("strips invisible characters before the length check", () => {
    expect(issues(general({ notes: "\u200B".repeat(12) }))[0].path).toEqual([
      "notes",
    ]);
  });

  it("requires the good-faith tick: CONSENT_REQUIRED on consents", () => {
    for (const consents of [undefined, []]) {
      const [issue] = issues(general({ consents }));
      expect(issue.path).toEqual(["consents"]);
      expect(issue.params?.appCode).toBe(ErrorCodes.CONSENT_REQUIRED);
    }
  });

  it("refuses the tick at an unknown version (B5's code)", () => {
    const [issue] = issues(
      general({
        consents: [{ kind: "REPORT_GOOD_FAITH", version: "1999-01-01" }],
      }),
    );
    expect(issue.params?.appCode).toBe(ErrorCodes.CONSENT_VERSION_UNKNOWN);
  });
});
