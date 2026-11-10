import { BulkRejectApplicationsInput, MAX_BULK_REJECT } from "./application";

// ON-SET 2 (R-17) — the wire bound for POST /v1/applications/reject. The
// service de-duplicates and re-checks the cap; this is the first gate.
describe("BulkRejectApplicationsInput", () => {
  const ids = (n: number): string[] =>
    Array.from({ length: n }, (_, i) => `a${i}`);

  it("accepts 1..MAX_BULK_REJECT ids", () => {
    expect(
      BulkRejectApplicationsInput.safeParse({ applicationIds: ids(1) }).success,
    ).toBe(true);
    expect(
      BulkRejectApplicationsInput.safeParse({
        applicationIds: ids(MAX_BULK_REJECT),
      }).success,
    ).toBe(true);
  });

  it("refuses an empty list, more than the cap, and blank ids", () => {
    expect(
      BulkRejectApplicationsInput.safeParse({ applicationIds: [] }).success,
    ).toBe(false);
    expect(
      BulkRejectApplicationsInput.safeParse({
        applicationIds: ids(MAX_BULK_REJECT + 1),
      }).success,
    ).toBe(false);
    expect(
      BulkRejectApplicationsInput.safeParse({ applicationIds: ["  "] }).success,
    ).toBe(false);
    expect(BulkRejectApplicationsInput.safeParse({}).success).toBe(false);
  });
});
