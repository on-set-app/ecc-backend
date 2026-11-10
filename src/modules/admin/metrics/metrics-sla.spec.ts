import { slaCutoffs, slaHoursFor, waitState } from "./metrics-sla";

const HOUR = 3_600_000;
const NOW = new Date("2026-11-10T12:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

describe("metrics-sla", () => {
  describe("slaHoursFor", () => {
    it("uses the queue SLA", () => {
      expect(slaHoursFor("projects")).toBe(24);
      expect(slaHoursFor("verifications")).toBe(48);
      expect(slaHoursFor("bookingAttention")).toBe(24);
      expect(slaHoursFor("reports", "NORMAL")).toBe(24);
      expect(slaHoursFor("reports", "HIGH")).toBe(24);
    });

    it("gives URGENT reports their own, shorter SLA", () => {
      expect(slaHoursFor("reports", "URGENT")).toBe(4);
    });
  });

  describe("waitState", () => {
    it("is overdue only once the wait exceeds the SLA", () => {
      expect(waitState(ago(25), NOW, 24)).toBe("overdue");
      expect(waitState(ago(24), NOW, 24)).toBe("atRisk");
    });

    it("is at risk past half the SLA", () => {
      expect(waitState(ago(13), NOW, 24)).toBe("atRisk");
      expect(waitState(ago(12), NOW, 24)).toBe("ok");
      expect(waitState(ago(3), NOW, 4)).toBe("atRisk");
      expect(waitState(ago(5), NOW, 4)).toBe("overdue");
    });

    it("is ok when fresh", () => {
      expect(waitState(ago(1), NOW, 24)).toBe("ok");
    });
  });

  describe("slaCutoffs", () => {
    it("returns the since-instants that mark overdue and at risk", () => {
      const { overdueBefore, atRiskBefore } = slaCutoffs(NOW, 24);
      expect(overdueBefore.toISOString()).toBe("2026-11-09T12:00:00.000Z");
      expect(atRiskBefore.toISOString()).toBe("2026-11-10T00:00:00.000Z");
    });

    it("agrees with waitState", () => {
      const { overdueBefore, atRiskBefore } = slaCutoffs(NOW, 4);
      for (const hours of [0, 1, 2, 2.5, 3.9, 4, 4.1, 10]) {
        const since = ago(hours);
        const expected =
          since < overdueBefore
            ? "overdue"
            : since < atRiskBefore
              ? "atRisk"
              : "ok";
        expect(waitState(since, NOW, 4)).toBe(expected);
      }
    });
  });
});
