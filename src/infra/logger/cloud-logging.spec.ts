import { cloudLoggingLevel } from "./cloud-logging";

describe("cloudLoggingLevel", () => {
  it.each([
    ["trace", "DEBUG"],
    ["debug", "DEBUG"],
    ["info", "INFO"],
    ["warn", "WARNING"],
    ["error", "ERROR"],
    ["fatal", "CRITICAL"],
  ])(
    "maps pino %s to Cloud Logging %s, keeping the pino label",
    (label, severity) => {
      expect(cloudLoggingLevel(label, 30)).toEqual({ severity, level: 30 });
    },
  );

  it("falls back to DEFAULT for an unknown label", () => {
    expect(cloudLoggingLevel("custom", 35)).toEqual({
      severity: "DEFAULT",
      level: 35,
    });
  });
});
