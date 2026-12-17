import {
  HIGH_PRIORITY_REPORT_THRESHOLD,
  atLeastPriority,
  autoReportPriority,
} from "./report-rules";

describe("autoReportPriority", () => {
  it("files MINOR_SAFETY as URGENT whatever the count", () => {
    expect(autoReportPriority("MINOR_SAFETY", 0)).toEqual({
      priority: "URGENT",
      bumpSubject: false,
    });
  });

  it("files NORMAL below the threshold", () => {
    expect(autoReportPriority("OTHER", 0)).toEqual({
      priority: "NORMAL",
      bumpSubject: false,
    });
  });

  it("files HIGH and bumps the subject on the third open report", () => {
    expect(
      autoReportPriority("OTHER", HIGH_PRIORITY_REPORT_THRESHOLD - 1),
    ).toEqual({ priority: "HIGH", bumpSubject: true });
  });
});

describe("atLeastPriority", () => {
  it("raises to the floor, never lowers", () => {
    expect(atLeastPriority("NORMAL", "HIGH")).toBe("HIGH");
    expect(atLeastPriority("URGENT", "HIGH")).toBe("URGENT");
    expect(atLeastPriority("HIGH", null)).toBe("HIGH");
  });
});
