import {
  applicantName,
  buildHeatmap,
  humanizeEnum,
  pct,
  ratio,
  reportLabel,
  roundHours,
} from "./metrics-format";

describe("metrics-format", () => {
  describe("humanizeEnum", () => {
    it("turns an enum value into sentence case", () => {
      expect(humanizeEnum("OFF_PLATFORM_CONTACT")).toBe("Off platform contact");
      expect(humanizeEnum("URGENT")).toBe("Urgent");
    });

    it("keeps known acronyms upper case", () => {
      expect(humanizeEnum("NATIONAL_ID")).toBe("National ID");
      expect(humanizeEnum("PORTFOLIO_URL")).toBe("Portfolio URL");
    });
  });

  describe("applicantName", () => {
    const none = { fullName: null, talentProfile: null, producerProfile: null };

    it("prefers the talent display name, then the company, then the legal name", () => {
      expect(
        applicantName({
          fullName: "Legal",
          talentProfile: { displayName: "Mona" },
          producerProfile: { companyName: "Nile" },
        }),
      ).toBe("Mona");
      expect(
        applicantName({
          ...none,
          fullName: "Legal",
          producerProfile: { companyName: "Nile" },
        }),
      ).toBe("Nile");
      expect(applicantName({ ...none, fullName: "Legal" })).toBe("Legal");
      expect(applicantName(none)).toBeNull();
    });
  });

  describe("reportLabel", () => {
    it("reads reason · subject", () => {
      expect(
        reportLabel({
          reason: "MINOR_SAFETY",
          subjectType: "PRODUCER_PROFILE",
        }),
      ).toBe("Minor safety · Producer profile");
    });
  });

  describe("roundHours", () => {
    it("rounds to two decimals and passes null through", () => {
      expect(roundHours(1.23456)).toBe(1.23);
      expect(roundHours(null)).toBeNull();
    });
  });

  describe("pct", () => {
    it("is null with nothing to divide by", () => {
      expect(pct(0, 0)).toBeNull();
    });

    it("rounds to one decimal", () => {
      expect(pct(1, 3)).toBe(33.3);
      expect(pct(2, 2)).toBe(100);
    });
  });

  describe("ratio", () => {
    it("is null with nothing to divide by and rounds to two decimals", () => {
      expect(ratio(5, 0)).toBeNull();
      expect(ratio(10, 3)).toBe(3.33);
    });
  });

  describe("buildHeatmap", () => {
    it("is 7 Saturday-first rows of 24 hours, zeros included", () => {
      const grid = buildHeatmap([
        // Postgres dow: 0 = Sunday … 6 = Saturday.
        { dow: 6, hour: 9, count: 3 },
        { dow: 0, hour: 23, count: 1 },
        { dow: 5, hour: 0, count: 2 },
      ]);
      expect(grid).toHaveLength(7);
      expect(grid.every((row) => row.length === 24)).toBe(true);
      expect(grid[0][9]).toBe(3); // Saturday
      expect(grid[1][23]).toBe(1); // Sunday
      expect(grid[6][0]).toBe(2); // Friday
      const total = grid.flat().reduce((a, b) => a + b, 0);
      expect(total).toBe(6);
    });

    it("ignores out-of-range cells instead of throwing", () => {
      const grid = buildHeatmap([{ dow: 9, hour: 30, count: 5 }]);
      expect(grid.flat().reduce((a, b) => a + b, 0)).toBe(0);
    });
  });
});
