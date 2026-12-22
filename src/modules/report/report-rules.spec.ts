import {
  HIGH_PRIORITY_REPORT_THRESHOLD,
  atLeastPriority,
  autoReportPriority,
  generalReportPriority,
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

// UX phase B8.
describe("SUSPICIOUS_CASTING", () => {
  it("files at least HIGH, without bumping the subject below the threshold", () => {
    expect(autoReportPriority("SUSPICIOUS_CASTING", 0)).toEqual({
      priority: "HIGH",
      bumpSubject: false,
    });
  });

  it("still bumps the subject on the third open report", () => {
    expect(
      autoReportPriority(
        "SUSPICIOUS_CASTING",
        HIGH_PRIORITY_REPORT_THRESHOLD - 1,
      ),
    ).toEqual({ priority: "HIGH", bumpSubject: true });
  });

  it("PRIVACY_CONCERN follows the usual rule", () => {
    expect(autoReportPriority("PRIVACY_CONCERN", 0).priority).toBe("NORMAL");
  });
});

describe("generalReportPriority", () => {
  it("takes the reason alone", () => {
    expect(generalReportPriority("SUSPICIOUS_CASTING")).toBe("HIGH");
    expect(generalReportPriority("HARASSMENT")).toBe("NORMAL");
    expect(generalReportPriority("FAKE_PROFILE")).toBe("NORMAL");
    expect(generalReportPriority("PRIVACY_CONCERN")).toBe("NORMAL");
    expect(generalReportPriority("OTHER")).toBe("NORMAL");
  });
});

describe("atLeastPriority", () => {
  it("raises to the floor, never lowers", () => {
    expect(atLeastPriority("NORMAL", "HIGH")).toBe("HIGH");
    expect(atLeastPriority("URGENT", "HIGH")).toBe("URGENT");
    expect(atLeastPriority("HIGH", null)).toBe("HIGH");
  });
});
