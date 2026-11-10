import {
  addBuckets,
  bucketStartOf,
  cairoDay,
  cairoDayStart,
  denseSeries,
  rangeWindow,
} from "./metrics-buckets";

describe("metrics-buckets", () => {
  describe("cairoDay", () => {
    it("reads the Cairo calendar day, not the UTC one", () => {
      // 22:30 UTC on 9 Nov is 00:30 on 10 Nov in Cairo (UTC+2 in November).
      expect(cairoDay(new Date("2026-11-09T22:30:00Z"))).toBe("2026-11-10");
      expect(cairoDay(new Date("2026-11-09T21:59:59Z"))).toBe("2026-11-09");
    });

    it("follows Egyptian summer time (UTC+3)", () => {
      // 21:30 UTC on 1 Jul is 00:30 on 2 Jul in Cairo.
      expect(cairoDay(new Date("2026-07-01T21:30:00Z"))).toBe("2026-07-02");
    });
  });

  describe("cairoDayStart", () => {
    it("is Cairo midnight as a UTC instant", () => {
      expect(cairoDayStart("2026-11-10").toISOString()).toBe(
        "2026-11-09T22:00:00.000Z",
      );
      expect(cairoDayStart("2026-07-02").toISOString()).toBe(
        "2026-07-01T21:00:00.000Z",
      );
    });

    it("handles the DST switch days", () => {
      // 24 Apr 2026: clocks jump 00:00 → 01:00, so the day starts at 01:00 EEST.
      expect(cairoDayStart("2026-04-24").toISOString()).toBe(
        "2026-04-23T22:00:00.000Z",
      );
      // 30 Oct 2026: the first day back on EET (UTC+2).
      expect(cairoDayStart("2026-10-30").toISOString()).toBe(
        "2026-10-29T22:00:00.000Z",
      );
    });
  });

  describe("bucketStartOf", () => {
    it("keeps the day for day buckets", () => {
      expect(bucketStartOf("2026-11-10", "day")).toBe("2026-11-10");
    });

    it("starts weeks on Saturday", () => {
      // 2026-11-10 is a Tuesday; the Saturday before is 2026-11-07.
      expect(bucketStartOf("2026-11-10", "week")).toBe("2026-11-07");
      expect(bucketStartOf("2026-11-07", "week")).toBe("2026-11-07");
      // Friday is the last day of the Egyptian week.
      expect(bucketStartOf("2026-11-13", "week")).toBe("2026-11-07");
      expect(bucketStartOf("2026-11-14", "week")).toBe("2026-11-14");
    });

    it("starts months on the first", () => {
      expect(bucketStartOf("2026-11-10", "month")).toBe("2026-11-01");
    });
  });

  describe("addBuckets", () => {
    it("steps days across a month end", () => {
      expect(addBuckets("2026-10-30", "day", 3)).toBe("2026-11-02");
      expect(addBuckets("2026-03-01", "day", -1)).toBe("2026-02-28");
    });

    it("steps weeks by seven days", () => {
      expect(addBuckets("2026-11-07", "week", -12)).toBe("2026-08-15");
    });

    it("steps months across a year end", () => {
      expect(addBuckets("2026-11-01", "month", -11)).toBe("2025-12-01");
      expect(addBuckets("2026-12-01", "month", 1)).toBe("2027-01-01");
    });
  });

  describe("rangeWindow", () => {
    const now = new Date("2026-11-10T10:00:00Z");

    it("7d: seven Cairo days ending today", () => {
      const w = rangeWindow("7d", now);
      expect(w.bucket).toBe("day");
      expect(w.bucketStarts).toEqual([
        "2026-11-04",
        "2026-11-05",
        "2026-11-06",
        "2026-11-07",
        "2026-11-08",
        "2026-11-09",
        "2026-11-10",
      ]);
      expect(w.start.toISOString()).toBe("2026-11-03T22:00:00.000Z");
      expect(w.end.toISOString()).toBe("2026-11-10T22:00:00.000Z");
    });

    it("30d has thirty points", () => {
      const w = rangeWindow("30d", now);
      expect(w.bucketStarts).toHaveLength(30);
      expect(w.bucketStarts[0]).toBe("2026-10-12");
    });

    it("90d: thirteen Saturday-first weeks", () => {
      const w = rangeWindow("90d", now);
      expect(w.bucket).toBe("week");
      expect(w.bucketStarts).toHaveLength(13);
      expect(w.bucketStarts[12]).toBe("2026-11-07");
      expect(w.bucketStarts[0]).toBe("2026-08-15");
      expect(w.end.toISOString()).toBe("2026-11-13T22:00:00.000Z");
    });

    it("12m: twelve calendar months", () => {
      const w = rangeWindow("12m", now);
      expect(w.bucket).toBe("month");
      expect(w.bucketStarts[0]).toBe("2025-12-01");
      expect(w.bucketStarts[11]).toBe("2026-11-01");
      expect(w.end.toISOString()).toBe("2026-11-30T22:00:00.000Z");
    });

    it("compares like for like: previous lasts exactly as long as the range so far", () => {
      // 2nd of the month, 12m: the range is 11 whole months plus ~1.5 days.
      // A whole-bucket comparison would set that against 12 full months.
      const at = new Date("2026-11-02T10:00:00Z");
      const w = rangeWindow("12m", at);
      expect(w.bucketStarts[0]).toBe("2025-12-01");
      expect(w.start.toISOString()).toBe("2025-11-30T22:00:00.000Z");
      expect(w.start.getTime() - w.previousFrom.getTime()).toBe(
        at.getTime() - w.start.getTime(),
      );
      expect(w.previousFrom.toISOString()).toBe("2024-12-29T10:00:00.000Z");
    });

    it("7d previous is the same span of hours just before", () => {
      const w = rangeWindow("7d", now);
      // 6 days + 12 h elapsed since 4 Nov 00:00 Cairo (3 Nov 22:00Z).
      expect(w.previousFrom.toISOString()).toBe("2026-10-28T10:00:00.000Z");
    });

    it("uses the Cairo day at UTC late evening", () => {
      const w = rangeWindow("7d", new Date("2026-11-10T22:30:00Z"));
      expect(w.bucketStarts[6]).toBe("2026-11-11");
    });
  });

  describe("denseSeries", () => {
    it("fills missing buckets with zero, in bucket order", () => {
      const totals = new Map([
        ["2026-11-09", 4],
        ["2026-11-07", 1],
        ["2026-10-01", 99],
      ]);
      expect(
        denseSeries(["2026-11-07", "2026-11-08", "2026-11-09"], totals),
      ).toEqual([1, 0, 4]);
    });
  });
});
