import { ReportListQuery, ReportSourceValues } from "./report";

// Round 4 set 3 follow-up: the admin queue can show only the reports a block
// filed, or only the direct ones — GET /v1/admin/reports?source=BLOCK.
describe("ReportListQuery.source", () => {
  it.each(ReportSourceValues)("accepts %s", (source) => {
    expect(ReportListQuery.parse({ source }).source).toBe(source);
  });

  it("is optional: absent means every source", () => {
    expect(ReportListQuery.parse({}).source).toBeUndefined();
  });

  it("rejects anything else", () => {
    for (const source of ["block", "ALL", ""]) {
      expect(ReportListQuery.safeParse({ source }).success).toBe(false);
    }
  });

  it("combines with the other filters", () => {
    expect(
      ReportListQuery.parse({
        status: "OPEN",
        priority: "HIGH",
        source: "BLOCK",
        limit: "5",
      }),
    ).toEqual({ status: "OPEN", priority: "HIGH", source: "BLOCK", limit: 5 });
  });
});
