import {
  CRON_JOB_NAMES,
  CRON_MODES,
  isCronJobName,
  resolveCronMode,
} from "./cron.constants";

describe("cron constants", () => {
  it("names exactly the twelve Cloud Scheduler jobs in infra/modules/gcp/scheduler.tf", () => {
    expect(Object.values(CRON_JOB_NAMES).sort()).toEqual(
      [
        "auth-rate-limit-sweep",
        "booking-auto-complete",
        "producer-verification-expiry",
        "project-apply-deadline",
        "rating-reminder",
        "saved-role-deadline",
        "saved-search-daily",
        "saved-search-instant",
        "shoot-day",
        "shoot-reminder",
        "tape-retention",
        "verification-retention",
      ].sort(),
    );
  });

  it("recognises job names and refuses anything else", () => {
    expect(isCronJobName("shoot-day")).toBe(true);
    expect(isCronJobName("drop-tables")).toBe(false);
    expect(isCronJobName(undefined)).toBe(false);
  });

  describe("resolveCronMode", () => {
    it("defaults to http in production", () => {
      expect(resolveCronMode({ NODE_ENV: "production" })).toBe(CRON_MODES.HTTP);
    });

    it("defaults to in-process elsewhere", () => {
      expect(resolveCronMode({ NODE_ENV: "development" })).toBe(
        CRON_MODES.IN_PROCESS,
      );
      expect(resolveCronMode({})).toBe(CRON_MODES.IN_PROCESS);
    });

    it("honours an explicit CRON_MODE", () => {
      expect(
        resolveCronMode({ NODE_ENV: "development", CRON_MODE: "http" }),
      ).toBe(CRON_MODES.HTTP);
      expect(
        resolveCronMode({ NODE_ENV: "production", CRON_MODE: "in-process" }),
      ).toBe(CRON_MODES.IN_PROCESS);
    });
  });
});
